import { after } from 'next/server';
import { Sandbox } from 'e2b';
import Anthropic from '@anthropic-ai/sdk';
import { supabaseAdmin } from '@/lib/supabase/server';
import { stopObserverLoop } from '@/lib/agents/observer';
import { SUMMARY_SYSTEM, SUMMARY_USER } from '@/lib/agents/prompts';
import { activeSandboxes } from '@/app/api/sandbox/create/route';
import { createInterviewSandbox } from '@/lib/e2b/sandbox';
import { isTestFile } from '@/lib/e2b/testFiles';
import { snapshotDecision, forGrading, tamperSignals, MAX_FILE_BYTES, MAX_SNAPSHOT_BYTES } from './gradingFiles';
import { statusFromReport } from '@/lib/e2b/testReport';
import { randomUUID } from 'node:crypto';
import { exec, detectTestCommand, type TestStatus } from '@/lib/e2b/exec';
import { normalizeSummary } from './score';
import { isPastDeadline } from './duration';

const anthropic = new Anthropic();

export type EndedBy = 'candidate' | 'interviewer' | 'deadline';

// The one way an interview ends: candidate Submit, interviewer End, or the deadline.
// 1. Atomically claim the session (status -> completed). A second submit/end, or submit racing
//    end, loses the claim and gets 409, so everything below happens exactly once.
// 2. Snapshot the candidate's project and store it, then kill their sandbox.
// 3. After the response: grade in a fresh sandbox, then write the summary.
// detached: called from a timer or a fire-and-forget path, where after() can't be relied on.
export async function finalizeSession(sessionId: string, endedBy: EndedBy, opts?: { detached?: boolean }) {
  const supabase = supabaseAdmin();
  const claimable = endedBy === 'interviewer' ? ['active', 'pending'] : ['active'];

  const { data: session, error: claimError } = await supabase
    .from('sessions')
    .update({ status: 'completed', ended_at: new Date().toISOString() })
    .eq('id', sessionId)
    .in('status', claimable)
    .select('*, challenges(*), rubrics(*)')
    .maybeSingle();
  // A database error is a 500 to retry, never "already ended": the candidate page treats 409 as
  // final.
  if (claimError) throw new Error(`session claim failed: ${claimError.message}`);
  if (!session) return { claimed: false as const };

  // From here the interview is over: drop the live entry first, so saves and terminal input stop
  // now (reconnecting requires an active session).
  const held = activeSandboxes.get(sessionId);
  activeSandboxes.delete(sessionId);
  stopObserverLoop(sessionId);
  held?.capture?.stop();

  // Never started: nothing to grade or score. Say so instead of inventing a neutral score.
  if (!session.started_at) {
    await supabase.from('insights').insert({
      session_id: sessionId,
      insight_type: 'summary',
      content: { status: 'no_show', one_line_summary: 'The candidate never started this interview, so there is nothing to evaluate.' },
    });
    return { claimed: true as const };
  }

  let sandbox: Sandbox | null = held?.sandbox ?? null;
  if (!sandbox && session.sandbox_id) {
    try { sandbox = await Sandbox.connect(session.sandbox_id); } catch { sandbox = null; }
  }
  let snapshot: Snapshot | null = null;
  if (sandbox) {
    try { snapshot = await snapshotProject(sandbox); } catch (e) { console.error('[finalize] snapshot failed:', e); }
    try { await sandbox.kill(); } catch (e) { console.error('[finalize] sandbox kill failed:', e); }
  }
  // The final code is stored before anything else, so a restart during grading loses nothing:
  // the retry route re-grades from this event.
  const { error: endError } = await supabase.from('events').insert({
    session_id: sessionId,
    event_type: 'session_end',
    raw_content: endedBy === 'deadline' ? 'Time limit reached; work submitted automatically' : 'Interview session ended',
    metadata: { ended_by: endedBy, files: snapshot?.files ?? null, not_copied: snapshot?.notCopied ?? [] },
  });
  if (endError) console.error('[finalize] session_end insert failed:', endError.message);

  runAfterResponse(() => gradeAndSummarize(sessionId, session, snapshot, endedBy), opts?.detached);
  return { claimed: true as const };
}

// after() only works inside a request; the deadline timer calls finalize outside one.
function runAfterResponse(fn: () => Promise<void>, detached = false) {
  const direct = () => { fn().catch(e => console.error('[finalize] background work failed:', e)); };
  if (detached) return direct();
  try { after(fn); } catch { direct(); }
}

// Lazy deadline: the candidate's status poll (every 5s) and the dashboard feed (every 2s) call
// this. The grace period lets the candidate's own auto-submit, which saves unsaved edits first,
// get there before the server ends it.
export async function enforceDeadline(s: { id: string; status: string; started_at: string | null; duration_minutes: number | null }) {
  if (s.status !== 'active' || !isPastDeadline(s)) return false;
  try {
    return (await finalizeSession(s.id, 'deadline')).claimed; // concurrent pollers: one claim wins
  } catch (e) {
    console.error('[deadline] auto-submit failed; the next poll retries:', e);
    return false;
  }
}

interface Snapshot { files: Record<string, string>; notCopied: string[] }

// The candidate's project when the interview ended, for review and grading: every text file except
// tests and runner-affecting files. Their processes may still be running, so each read is capped
// at the moment of reading (a file can grow after it was listed) and refuses symlinks.
async function snapshotProject(sandbox: Sandbox): Promise<Snapshot> {
  const list = await exec(
    sandbox,
    `cd /home/user/project && find . -type f -not -path "*/node_modules/*" -not -path "*/.*" -not -path "*/__pycache__/*" -not -name "*.pyc" -printf '%s %P\\n' | head -500`,
    10_000,
  );
  const files: Record<string, string> = {};
  const notCopied: string[] = [];
  let total = 0;
  for (const line of list.stdout.split('\n').filter(Boolean)) {
    const space = line.indexOf(' ');
    const rel = line.slice(space + 1);
    const decision = snapshotDecision(rel, Number(line.slice(0, space)));
    if (decision === 'pristine') continue;
    if (decision === 'skip' || total >= MAX_SNAPSHOT_BYTES) { notCopied.push(rel); continue; }
    // rel passed SAFE_PATH (no quotes or shell characters).
    const r = await exec(sandbox, `f='/home/user/project/${rel}'; test -f "$f" && ! test -L "$f" && head -c ${MAX_FILE_BYTES + 1} "$f"`, 10_000);
    const text = r.exitCode === 0 ? r.stdout : null;
    if (text === null || Buffer.byteLength(text) > MAX_FILE_BYTES || text.includes('\u0000') || text.includes('\uFFFD')) {
      notCopied.push(rel); // vanished, became a link, grew, or binary
      continue;
    }
    files[rel] = text;
    total += text.length;
  }
  return { files, notCopied };
}

// Grading never runs where the candidate worked: they have sudo there and can change the tests.
// A fresh sandbox gets the challenge files as written, with the candidate's files on top.
// The verdict comes from the runner's report at an unguessable path, not its exit code.
async function gradeInFreshSandbox(challenge: any, graded: Record<string, string>) {
  const original: Record<string, string> = challenge?.generated_files || {};
  const reportPath = `/tmp/atrium-report-${randomUUID()}`;
  const test = detectTestCommand(original, reportPath);
  if (!test || !Object.keys(original).some(isTestFile)) {
    return { status: 'not_run' as TestStatus, output: 'This challenge has no tests.' };
  }
  let sb: Sandbox | null = null;
  try {
    ({ sandbox: sb } = await createInterviewSandbox({ ...original, ...graded }, challenge.description || '', 10 * 60_000));
    const present = await exec(sb, 'ls /home/user/project/.atrium_tests/ 2>/dev/null | head -1', 5000);
    if (!present.stdout.trim()) return { status: 'not_run' as TestStatus, output: 'No tests were found to run.' };
    const r = await exec(sb, test.cmd, 120_000);
    if (r.timedOut) return { status: 'timeout' as TestStatus, output: 'Tests timed out after 120s.' };
    const report = await exec(sb, `head -c 5000000 ${reportPath} 2>/dev/null`, 10_000);
    return {
      status: statusFromReport(test.report, report.exitCode === 0 && report.stdout ? report.stdout : null),
      output: [r.stdout, r.stderr].filter(Boolean).join('\n'),
    };
  } finally {
    await sb?.kill().catch(() => {});
  }
}

async function gradeAndSummarize(sessionId: string, session: any, snapshot: Snapshot | null, endedBy: EndedBy) {
  const supabase = supabaseAdmin();
  const challenge = session.challenges;
  let status: TestStatus = 'not_run';
  let output = 'The final code could not be read from the sandbox, so the tests did not run.';
  const reviewFlags = snapshot ? tamperSignals(snapshot.files) : [];
  if (snapshot) {
    const { graded, notApplied } = forGrading(snapshot.files, challenge?.generated_files || {});
    try {
      ({ status, output } = await gradeInFreshSandbox(challenge, graded));
    } catch (e) {
      console.error('[finalize] grading failed:', e);
      output = 'The grading sandbox failed, so the tests did not run.';
    }
    const notes = [
      snapshot.notCopied.length && `Not included (binary, too large or unusual name): ${snapshot.notCopied.join(', ')}`,
      notApplied.length && `Changes to these challenge files were not applied in grading (the challenge's versions were used): ${notApplied.join(', ')}`,
    ].filter(Boolean);
    if (notes.length) output = `${notes.join('\n')}\n\n${output}`;
  }
  const { error } = await supabase.from('events').insert({
    session_id: sessionId,
    event_type: 'submission',
    raw_content: output.slice(-20000),
    metadata: { test_status: status, ended_by: endedBy, graded_in: 'fresh_sandbox', not_copied: snapshot?.notCopied ?? [], review_flags: reviewFlags },
  });
  if (error) console.error('[finalize] submission event insert failed:', error.message);

  await writeSummary(sessionId, session, challenge, session.rubrics);
}

// Retry for a lost or failed evaluation: if grading never recorded a result (e.g. a deploy
// restarted the server mid-grade), grade again from the stored snapshot, then summarize.
export async function retryEvaluation(sessionId: string, session: any) {
  const supabase = supabaseAdmin();
  const [{ data: submission }, { data: end }] = await Promise.all([
    supabase.from('events').select('id').eq('session_id', sessionId).eq('event_type', 'submission').limit(1).maybeSingle(),
    supabase.from('events').select('metadata').eq('session_id', sessionId).eq('event_type', 'session_end')
      .order('id', { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (submission) return writeSummary(sessionId, session, session.challenges, session.rubrics);
  const files = end?.metadata?.files;
  const snapshot = files ? { files, notCopied: end.metadata.not_copied ?? [] } : null;
  return gradeAndSummarize(sessionId, session, snapshot, end?.metadata?.ended_by ?? 'interviewer');
}

// The candidate's end state for the evaluation: which files they changed (original and final
// text, so the fix itself is visible) and the fresh-sandbox test result.
function describeFinalWork(original: Record<string, string>, final: Record<string, string> | null, submission: any): string {
  const parts: string[] = [];
  const status = submission?.metadata?.test_status;
  parts.push(status
    ? `Final test result (graded in a fresh sandbox with the original tests): ${status}\n${String(submission.raw_content || '').slice(-3000)}`
    : 'Final test result: not recorded.');
  if (!final) {
    parts.push('The final code could not be captured.');
  } else {
    const changed = Object.keys(final).filter(p => final[p] !== original[p] && p !== 'README.md');
    parts.push(changed.length ? `Files the candidate changed or added: ${changed.join(', ')}` : 'The candidate did not change any files.');
    let budget = 40_000;
    for (const p of changed) {
      const block = `--- ${p} ---\n${original[p] !== undefined ? `[original]\n${original[p].slice(0, 6000)}\n[final]\n` : '[new file]\n'}${final[p].slice(0, 6000)}`;
      if (block.length > budget) { parts.push(`(${p} and later files omitted for length)`); break; }
      parts.push(block);
      budget -= block.length;
    }
  }
  return parts.join('\n\n');
}

// Also used to retry a failed or lost evaluation (POST /api/sessions/[id]/summary).
export async function writeSummary(sessionId: string, session: any, challenge: any, rubric: any) {
  const supabase = supabaseAdmin();
  const durationSeconds = Math.floor(
    (new Date(session.ended_at).getTime() - new Date(session.started_at).getTime()) / 1000
  );

  // The latest 200 events (the end of the session, including the submission), oldest first.
  // Earlier summaries are left out, so a retry is judged on the evidence alone.
  // Tutor exchanges, the final code and the grading result are fetched separately and in full: in
  // the 200 truncated entries, terminal output crowds them out and the 200-character cut drops
  // what matters (the tutor's reply, the test output).
  const [{ data: recentEvents }, { data: allInsights }, { data: tutorChats }, { data: ends }, { data: subs }] = await Promise.all([
    supabase.from('events').select('*').eq('session_id', sessionId).order('id', { ascending: false }).limit(200),
    supabase.from('insights').select('*').eq('session_id', sessionId).neq('insight_type', 'summary').order('id', { ascending: true }),
    supabase.from('events').select('raw_content').eq('session_id', sessionId)
      .eq('event_type', 'claude_code_event').eq('metadata->>source', 'claude_chat').order('id', { ascending: true }).limit(100),
    supabase.from('events').select('metadata').eq('session_id', sessionId).eq('event_type', 'session_end').order('id', { ascending: false }).limit(1),
    supabase.from('events').select('raw_content, metadata').eq('session_id', sessionId).eq('event_type', 'submission').order('id', { ascending: false }).limit(1),
  ]);
  const finalWork = describeFinalWork(challenge?.generated_files || {}, ends?.[0]?.metadata?.files ?? null, subs?.[0] ?? null);
  const events = (recentEvents || []).reverse();

  let content: Record<string, any>;
  try {
    const response = await anthropic.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      output_config: { effort: 'medium' },
      system: SUMMARY_SYSTEM,
      messages: [{
        role: 'user',
        content: SUMMARY_USER(
          challenge?.description || '',
          challenge?.expected_bugs || [],
          rubric?.criteria || [],
          events,
          allInsights || [],
          durationSeconds,
          tutorChats || [],
          finalWork,
        ),
      }],
    });
    const text = response.content.find(b => b.type === 'text')?.text ?? '';
    content = normalizeSummary(JSON.parse(text.replace(/```json\n?|\n?```/g, '').trim()), rubric?.criteria || []);
    // The final test run is a fact, not a judgement: attach it from the submission event.
    const submission = events.filter(e => e.event_type === 'submission').at(-1);
    content.final_tests = submission?.metadata?.test_status ?? 'not_run';
    content.review_flags = submission?.metadata?.review_flags ?? [];
    // How much of the rubric the overall score stands on (criteria with evidence, by weight).
    const totalWeight = content.rubric_scores.reduce((t: number, r: any) => t + r.weight, 0);
    const scoredWeight = content.rubric_scores.filter((r: any) => !r.insufficient_evidence).reduce((t: number, r: any) => t + r.weight, 0);
    content.scored_weight_pct = totalWeight ? Math.round((scoredWeight / totalWeight) * 100) : 0;
  } catch (e) {
    console.error('[finalize] summary generation failed:', e);
    // Never a fake score: the dashboard shows "evaluation failed" instead of 0.0/10.
    content = { status: 'failed', one_line_summary: 'The evaluation could not be generated.' };
  }

  const { error } = await supabase.from('insights').insert({ session_id: sessionId, insight_type: 'summary', content });
  if (error) console.error('[finalize] summary insert failed:', error.message);
}
