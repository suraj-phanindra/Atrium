import { after } from 'next/server';
import { Sandbox } from 'e2b';
import Anthropic from '@anthropic-ai/sdk';
import { supabaseAdmin } from '@/lib/supabase/server';
import { stopObserverLoop } from '@/lib/agents/observer';
import { SUMMARY_SYSTEM, SUMMARY_USER } from '@/lib/agents/prompts';
import { activeSandboxes } from '@/app/api/sandbox/create/route';
import { createInterviewSandbox } from '@/lib/e2b/sandbox';
import { isTestFile } from '@/lib/e2b/testFiles';
import { exec, testStatusOf, detectTestCommand, type TestStatus } from '@/lib/e2b/exec';
import { normalizeSummary } from './score';

const anthropic = new Anthropic();

export type EndedBy = 'candidate' | 'interviewer' | 'deadline';

// The one way an interview ends: candidate Submit, interviewer End, or the deadline.
// 1. Atomically claim the session (status -> completed). A second submit/end, or submit racing
//    end, loses the claim and gets 409, so everything below happens exactly once.
// 2. Snapshot the candidate's source files, then kill their sandbox.
// 3. After the response: grade in a fresh sandbox, then write the summary.
export async function finalizeSession(sessionId: string, endedBy: EndedBy) {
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
  let source: Record<string, string> | null = null;
  if (sandbox) {
    try { source = await snapshotSource(sandbox); } catch (e) { console.error('[finalize] snapshot failed:', e); }
    try { await sandbox.kill(); } catch (e) { console.error('[finalize] sandbox kill failed:', e); }
  }
  await supabase.from('events').insert({
    session_id: sessionId,
    event_type: 'session_end',
    raw_content: endedBy === 'deadline' ? 'Time limit reached; work submitted automatically' : 'Interview session ended',
    metadata: { ended_by: endedBy },
  });

  after(() => gradeAndSummarize(sessionId, session, source, endedBy));
  return { claimed: true as const };
}

// Lazy deadline: the candidate's status poll (every 5s) and the dashboard feed (every 2s) call
// this. The grace period lets the candidate's own auto-submit, which saves unsaved edits first,
// get there before the server ends it.
const DEADLINE_GRACE_MS = 60_000;
export async function enforceDeadline(s: { id: string; status: string; started_at: string | null; duration_minutes: number | null }) {
  if (s.status !== 'active' || !s.started_at) return false;
  const deadline = new Date(s.started_at).getTime() + (s.duration_minutes ?? 45) * 60_000;
  if (Date.now() < deadline + DEADLINE_GRACE_MS) return false;
  try {
    return (await finalizeSession(s.id, 'deadline')).claimed; // concurrent pollers: one claim wins
  } catch (e) {
    console.error('[deadline] auto-submit failed; the next poll retries:', e);
    return false;
  }
}

const SOURCE_FILE = /\.(py|js|jsx|ts|tsx|mjs|cjs)$/;
const SAFE_PATH = /^\w[\w.\-/]*$/; // plain names only: these paths are reused in the grading sandbox
const NEVER_COPY = /(^|\/)(conftest|sitecustomize|usercustomize)\.py$/;

// The candidate's code when the interview ended: source files only. Tests, configs and
// dependency manifests always come from the challenge as written.
async function snapshotSource(sandbox: Sandbox): Promise<Record<string, string>> {
  const list = await exec(
    sandbox,
    'cd /home/user/project && find . -type f -size -200k -not -path "*/node_modules/*" -not -path "*/.*" | head -300',
    10_000,
  );
  const files: Record<string, string> = {};
  for (const rel of list.stdout.split('\n').map(l => l.replace(/^\.\//, '')).filter(Boolean)) {
    if (!SOURCE_FILE.test(rel) || !SAFE_PATH.test(rel) || rel.includes('..') || isTestFile(rel) || NEVER_COPY.test(rel)) continue;
    files[rel] = await sandbox.files.read(`/home/user/project/${rel}`);
  }
  return files;
}

// Grading never runs where the candidate worked: they have sudo there and can change the tests.
// A fresh sandbox gets the challenge files as written, with the candidate's source on top.
async function gradeInFreshSandbox(challenge: any, source: Record<string, string>) {
  const testCmd = detectTestCommand(challenge?.generated_files || {});
  if (!testCmd) return { status: 'not_run' as TestStatus, output: 'This challenge has no tests.' };
  let sb: Sandbox | null = null;
  try {
    ({ sandbox: sb } = await createInterviewSandbox(
      { ...challenge.generated_files, ...source },
      challenge.description || '',
      10 * 60_000,
    ));
    const r = await exec(sb, testCmd, 120_000);
    return {
      status: testStatusOf(r),
      output: r.timedOut ? 'Tests timed out after 120s.' : [r.stdout, r.stderr].filter(Boolean).join('\n'),
    };
  } finally {
    await sb?.kill().catch(() => {});
  }
}

async function gradeAndSummarize(sessionId: string, session: any, source: Record<string, string> | null, endedBy: EndedBy) {
  const supabase = supabaseAdmin();
  const challenge = session.challenges;
  let status: TestStatus = 'not_run';
  let output = 'The final code could not be read from the sandbox, so the tests did not run.';
  if (source) {
    try {
      ({ status, output } = await gradeInFreshSandbox(challenge, source));
    } catch (e) {
      console.error('[finalize] grading failed:', e);
      output = 'The grading sandbox failed, so the tests did not run.';
    }
  }
  const { error } = await supabase.from('events').insert({
    session_id: sessionId,
    event_type: 'submission',
    raw_content: output.slice(-20000),
    metadata: { test_status: status, ended_by: endedBy, files: source },
  });
  if (error) console.error('[finalize] submission event insert failed:', error.message);

  await writeSummary(sessionId, session, challenge, session.rubrics);
}

// Also used to retry a failed or lost evaluation (POST /api/sessions/[id]/summary).
export async function writeSummary(sessionId: string, session: any, challenge: any, rubric: any) {
  const supabase = supabaseAdmin();
  const durationSeconds = Math.floor(
    (new Date(session.ended_at).getTime() - new Date(session.started_at).getTime()) / 1000
  );

  // The latest 200 events (the end of the session, including the submission), oldest first.
  // Earlier summaries are left out, so a retry is judged on the evidence alone.
  const [{ data: recentEvents }, { data: allInsights }] = await Promise.all([
    supabase.from('events').select('*').eq('session_id', sessionId).order('id', { ascending: false }).limit(200),
    supabase.from('insights').select('*').eq('session_id', sessionId).neq('insight_type', 'summary').order('id', { ascending: true }),
  ]);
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
          durationSeconds
        ),
      }],
    });
    const text = response.content.find(b => b.type === 'text')?.text ?? '';
    content = normalizeSummary(JSON.parse(text.replace(/```json\n?|\n?```/g, '').trim()), rubric?.criteria || []);
    // The final test run is a fact, not a judgement: attach it from the submission event.
    const submission = events.filter(e => e.event_type === 'submission').at(-1);
    content.final_tests = submission?.metadata?.test_status ?? 'not_run';
  } catch (e) {
    console.error('[finalize] summary generation failed:', e);
    // Never a fake score: the dashboard shows "evaluation failed" instead of 0.0/10.
    content = { status: 'failed', one_line_summary: 'The evaluation could not be generated.' };
  }

  const { error } = await supabase.from('insights').insert({ session_id: sessionId, insight_type: 'summary', content });
  if (error) console.error('[finalize] summary insert failed:', error.message);
}
