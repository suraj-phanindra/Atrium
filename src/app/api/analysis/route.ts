import { startObserverLoop } from '@/lib/agents/observer';
import { sessionHasStatus } from '@/lib/supabase/server';

// Starts the observer for a live interview. Idempotent: reloads don't stack loops. There is no
// stop action (the loop stops itself when the session ends) and no replay-from-zero cycle.
export async function POST(req: Request) {
  try {
    const { session_id, action } = await req.json();
    if (action !== 'start') {
      return Response.json({ error: 'Invalid action' }, { status: 400 });
    }
    if (!(await sessionHasStatus(session_id, 'active'))) {
      return Response.json({ error: 'No active interview session' }, { status: 403 });
    }
    await startObserverLoop(session_id);
    return Response.json({ status: 'started', session_id });
  } catch (error) {
    console.error('[analysis] start failed:', error);
    return Response.json({ error: 'Could not start analysis' }, { status: 500 });
  }
}
