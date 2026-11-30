import { finalizeSession } from '@/lib/session/finalize';
import { supabaseAdmin } from '@/lib/supabase/server';
import { deadlineMs } from '@/lib/session/duration';

// Candidate submit. All the work (claim, final tests, kill, summary) is in finalizeSession,
// shared with the interviewer's End so the two can't diverge or both run.
export async function POST(req: Request) {
  try {
    const { session_id, auto } = await req.json();
    if (typeof session_id !== 'string') {
      return Response.json({ error: 'session_id required' }, { status: 400 });
    }
    // auto: the candidate's page says the time limit was reached. Recorded as "deadline" only if
    // the server's clock agrees (5s of skew allowed); otherwise it is an ordinary submit.
    let endedBy: 'candidate' | 'deadline' = 'candidate';
    if (auto === true) {
      const { data: s } = await supabaseAdmin().from('sessions').select('started_at, duration_minutes').eq('id', session_id).maybeSingle();
      const deadline = s ? deadlineMs(s) : null;
      if (deadline !== null && Date.now() >= deadline - 5_000) endedBy = 'deadline';
    }
    const result = await finalizeSession(session_id, endedBy);
    if (!result.claimed) {
      return Response.json({ error: 'This interview is not active' }, { status: 409 });
    }
    return Response.json({ success: true });
  } catch (error) {
    console.error('[submit] failed:', error);
    return Response.json({ error: 'Submit failed. Try again.' }, { status: 500 });
  }
}
