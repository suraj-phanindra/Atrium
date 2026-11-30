import { after } from 'next/server';
import { Sandbox } from 'e2b';
import Anthropic from '@anthropic-ai/sdk';
import { supabaseAdmin } from '@/lib/supabase/server';
import { stopObserverLoop } from '@/lib/agents/observer';
import { SUMMARY_SYSTEM, SUMMARY_USER } from '@/lib/agents/prompts';
import { activeSandboxes } from '@/app/api/sandbox/create/route';
import { exec, testStatusOf, detectTestCommand, type TestStatus } from '@/lib/e2b/exec';
import { normalizeSummary } from './score';

const anthropic = new Anthropic();

export type EndedBy = 'candidate' | 'interviewer';

// The one way an interview ends, shared by candidate Submit and interviewer End.
// 1. Atomically claim the session (status -> completed). A second submit/end, or submit racing
//    end, loses the claim and gets 409, so tests, kill and summary happen exactly once. The
//    candidate page sees "completed" on its next poll and locks the editor straight away.
// 2. Run the final tests, record them, kill the sandbox.
// 3. Generate the summary after the response is sent, so nobody waits on the model call.
export async function finalizeSession(sessionId: string, endedBy: EndedBy) {
  const supabase = supabaseAdmin();
  const claimable = endedBy === 'candidate' ? ['active'] : ['active', 'pending'];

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
  // now rather than after the final tests (reconnecting requires an active session).
  const held = activeSandboxes.get(sessionId);
  activeSandboxes.delete(sessionId);
  stopObserverLoop(sessionId);
  const challenge = (session as any).challenges;
  const rubric = (session as any).rubrics;

  // Never started: nothing to test or score. Say so instead of inventing a neutral score.
  if (!session.started_at) {
    held?.capture?.stop();
    await supabase.from('insights').insert({
      session_id: sessionId,
      insight_type: 'summary',
      content: { status: 'no_show', one_line_summary: 'The candidate never started this interview, so there is nothing to evaluate.' },
    });
    return { claimed: true as const, testStatus: 'not_run' as TestStatus };
  }

  // Final tests in the candidate's sandbox, then kill it.
  let sandbox: Sandbox | null = held?.sandbox ?? null;
  if (!sandbox && session.sandbox_id) {
    try { sandbox = await Sandbox.connect(session.sandbox_id); } catch { sandbox = null; }
  }

  let testStatus: TestStatus = 'not_run';
  let testNote = sandbox ? 'No tests ran.' : 'Sandbox unavailable, so the final tests could not run.';
  const testCmd = detectTestCommand(challenge?.generated_files || {});
  if (sandbox && testCmd) {
    try {
      const present = await exec(sandbox, 'ls /home/user/project/.atrium_tests/ 2>/dev/null | head -1', 5000);
      if (present.stdout.trim()) {
        const tests = await exec(sandbox, testCmd, 60000);
        testStatus = testStatusOf(tests);
        testNote = tests.timedOut ? 'Tests timed out after 60s.' : [tests.stdout, tests.stderr].filter(Boolean).join('\n');
      } else {
        testNote = 'The hidden tests were missing from the sandbox.';
      }
    } catch (e) {
      console.error('[finalize] final tests failed to run:', e);
      testNote = 'The final tests could not run (sandbox error).';
    }
  }

  const { error: submissionError } = await supabase.from('events').insert({
    session_id: sessionId,
    event_type: 'submission',
    raw_content: testNote.slice(-20000),
    metadata: { test_status: testStatus, ended_by: endedBy },
  });
  if (submissionError) console.error('[finalize] submission event insert failed:', submissionError.message);

  held?.capture?.stop();
  if (sandbox) {
    try { await sandbox.kill(); } catch (e) { console.error('[finalize] sandbox kill failed:', e); }
  }
  await supabase.from('events').insert({ session_id: sessionId, event_type: 'session_end', raw_content: 'Interview session ended' });

  after(() => writeSummary(sessionId, session, challenge, rubric));
  return { claimed: true as const, testStatus };
}

// Also used to retry a failed or lost evaluation (POST /api/sessions/[id]/summary).
export async function writeSummary(sessionId: string, session: any, challenge: any, rubric: any) {
  const supabase = supabaseAdmin();
  const durationSeconds = Math.floor(
    (new Date(session.ended_at).getTime() - new Date(session.started_at).getTime()) / 1000
  );

  // The latest 200 events (the end of the session, including the submission), oldest first.
  const [{ data: recentEvents }, { data: allInsights }] = await Promise.all([
    supabase.from('events').select('*').eq('session_id', sessionId).order('id', { ascending: false }).limit(200),
    supabase.from('insights').select('*').eq('session_id', sessionId).order('id', { ascending: true }),
  ]);
  const events = (recentEvents || []).reverse();

  let content: Record<string, unknown>;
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

