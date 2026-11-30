import { finalizeSession } from '@/lib/session/finalize';

// Candidate submit. All the work (claim, final tests, kill, summary) is in finalizeSession,
// shared with the interviewer's End so the two can't diverge or both run.
export async function POST(req: Request) {
  try {
    const { session_id, auto } = await req.json();
    if (typeof session_id !== 'string') {
      return Response.json({ error: 'session_id required' }, { status: 400 });
    }
    // auto: the candidate's page submitted at the time limit; record it as such.
    const result = await finalizeSession(session_id, auto === true ? 'deadline' : 'candidate');
    if (!result.claimed) {
      return Response.json({ error: 'This interview is not active' }, { status: 409 });
    }
    return Response.json({ success: true });
  } catch (error) {
    console.error('[submit] failed:', error);
    return Response.json({ error: 'Submit failed. Try again.' }, { status: 500 });
  }
}
