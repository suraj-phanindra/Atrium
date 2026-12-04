import { Sandbox } from 'e2b';
import { supabaseAdmin, sessionHasStatus } from '@/lib/supabase/server';
import { createInterviewSandbox } from '@/lib/e2b/sandbox';
import { startActivityCapture } from '@/lib/e2b/monitor';
import { startObserverLoop } from '@/lib/agents/observer';
import { deadlineMs, isPastDeadline, DEADLINE_GRACE_MS } from '@/lib/session/duration';
import { configOf, sandboxEnv, curveballDueMs } from '@/lib/challenge/config';
import { newSessionToken } from '@/lib/llm/meter';

type Capture = Awaited<ReturnType<typeof startActivityCapture>>;
export interface SandboxInfo {
  sandbox: Sandbox;
  capture: Capture;
  size?: { cols: number; rows: number }; // last size the client asked for, reused on reconnect
  reconnected?: boolean; // set when a new PTY replaced the old one; the input route reports it once
  deadline: number | null; // started_at + duration, ms
}

// Past the time limit (plus grace), every candidate endpoint stops working and the interview is
// submitted. A timer does it on schedule; the check in getOrReconnectSandbox covers a timer lost to
// a restart. finalize is imported lazily: it imports this module.
const deadlineTimers = new Map<string, ReturnType<typeof setTimeout>>();
function expire(sessionId: string) {
  import('@/lib/session/finalize')
    .then(m => m.finalizeSession(sessionId, 'deadline', { detached: true }))
    .catch(e => console.error('[sandbox] deadline submit failed:', e));
}
function scheduleDeadline(sessionId: string, deadline: number | null) {
  if (deadline === null || deadlineTimers.has(sessionId)) return;
  const t = setTimeout(() => { deadlineTimers.delete(sessionId); expire(sessionId); },
    Math.max(0, deadline + DEADLINE_GRACE_MS - Date.now()));
  t.unref?.();
  deadlineTimers.set(sessionId, t);
}

// The curveball fires on its own at its minute; a lost timer is covered by the check on polls.
const curveballTimers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleCurveball(sessionId: string, due: number | null, alreadyFired: boolean) {
  if (due === null || alreadyFired || curveballTimers.has(sessionId)) return;
  const t = setTimeout(() => {
    curveballTimers.delete(sessionId);
    import('@/lib/session/curveball')
      .then(m => m.fireCurveball(sessionId, 'auto'))
      .catch(e => console.error('[sandbox] curveball failed:', e));
  }, Math.max(0, due - Date.now()));
  t.unref?.();
  curveballTimers.set(sessionId, t);
}

const activeSandboxes = new Map<string, SandboxInfo>();
// One reconnect per session at a time. Without this, requests arriving together after a restart
// each start their own PTY, and every PTY echoes into the same terminal channel.
const reconnecting = new Map<string, Promise<SandboxInfo | null>>();

type Size = { cols: number; rows: number };

async function reconnectSandbox(sessionId: string, previous?: SandboxInfo, size?: Size): Promise<SandboxInfo | null> {
  const supabase = supabaseAdmin();
  const { data: session } = await supabase
    .from('sessions')
    .select('sandbox_id, status, started_at, duration_minutes, curveball_at, challenges(config)')
    .eq('id', sessionId)
    .single();

  if (!session?.sandbox_id || session.status !== 'active') return null;
  if (isPastDeadline(session)) {
    expire(sessionId);
    return null;
  }

  previous?.capture?.stop();
  try {
    const sandbox = await Sandbox.connect(session.sandbox_id);
    // Start the new shell at the size the client last reported, so even the first command after a
    // restart has the right width.
    const startSize = previous?.size ?? size;
    const capture = await startActivityCapture(sandbox, sessionId, startSize);
    const info: SandboxInfo = { sandbox, capture, size: startSize, reconnected: !startSize, deadline: deadlineMs(session) };
    activeSandboxes.set(sessionId, info);
    scheduleDeadline(sessionId, info.deadline);
    scheduleCurveball(sessionId, curveballDueMs(session), !!session.curveball_at);
    // After a restart the observer loop is gone too; start it again (idempotent).
    startObserverLoop(sessionId).catch(e => console.error('[sandbox] observer restart failed:', e));
    return info;
  } catch (e) {
    console.error('[sandbox] reconnect failed:', e);
    return null;
  }
}

function reconnectOnce(sessionId: string, previous?: SandboxInfo, size?: Size) {
  let p = reconnecting.get(sessionId);
  if (!p) {
    p = reconnectSandbox(sessionId, previous, size).finally(() => reconnecting.delete(sessionId));
    reconnecting.set(sessionId, p);
  }
  return p;
}

// The in-memory entry exists only while the interview is active: finalizeSession removes it, and
// reconnecting requires status 'active', so every caller is implicitly status-guarded.
export async function getOrReconnectSandbox(sessionId: string, size?: Size): Promise<SandboxInfo | null> {
  const existing = activeSandboxes.get(sessionId);
  if (existing) {
    if (existing.deadline !== null && Date.now() >= existing.deadline + DEADLINE_GRACE_MS) {
      expire(sessionId);
      return null;
    }
    return existing;
  }
  return reconnectOnce(sessionId, undefined, size);
}

// The PTY stopped accepting input: replace it, stopping the old capture so it can't leak.
export async function forceReconnectSandbox(sessionId: string, size?: Size): Promise<SandboxInfo | null> {
  const previous = activeSandboxes.get(sessionId);
  activeSandboxes.delete(sessionId);
  return reconnectOnce(sessionId, previous, size);
}

// Creating takes 30-90s; a reload meanwhile joins the same attempt instead of starting another.
const creating = new Map<string, Promise<Response>>();

export async function POST(req: Request) {
  let session_id: unknown;
  try {
    ({ session_id } = await req.json());
  } catch {
    return Response.json({ error: 'session_id required' }, { status: 400 });
  }
  if (typeof session_id !== 'string') {
    return Response.json({ error: 'session_id required' }, { status: 400 });
  }
  let p = creating.get(session_id);
  if (!p) {
    p = createSandbox(session_id).finally(() => creating.delete(session_id as string));
    creating.set(session_id, p);
  }
  return (await p).clone();
}

async function createSandbox(session_id: string): Promise<Response> {
  let created: Sandbox | null = null;
  try {
    if (!(await sessionHasStatus(session_id, 'pending'))) {
      return Response.json({ error: 'Interview is not waiting for a sandbox' }, { status: 409 });
    }
    const supabase = supabaseAdmin();

    const { data: session, error: sessionError } = await supabase
      .from('sessions')
      .select('*, challenges(*)')
      .eq('id', session_id)
      .single();

    if (sessionError || !session) {
      return Response.json({ error: 'Session not found' }, { status: 404 });
    }

    const challenge = (session as any).challenges;
    if (!challenge) {
      return Response.json({ error: 'No challenge associated with session' }, { status: 400 });
    }

    // Metered model access (saved challenges like Kettleby): the sandbox gets a per-session token
    // for Atrium's proxy, never a real key. The token only works while the session is active.
    const cfg = configOf(challenge);
    let envs: Record<string, string> | undefined;
    if (cfg.models) {
      const token = newSessionToken();
      const { error: tokenError } = await supabase.from('sessions').update({ llm_token: token }).eq('id', session_id);
      if (tokenError) throw new Error(`could not store the model token: ${tokenError.message}`);
      envs = sandboxEnv(cfg, token);
    }
    const { sandboxId, sandbox } = await createInterviewSandbox(
      challenge.generated_files,
      challenge.description,
      undefined,
      { envs, agent: !!cfg.models?.agent },
    );
    created = sandbox;

    const capture = await startActivityCapture(sandbox, session_id);

    // Only a still-pending session becomes active; if the interviewer ended it meanwhile, this
    // matches nothing and the new sandbox is killed below.
    const startedAt = new Date().toISOString();
    const { data: started } = await supabase.from('sessions').update({
      sandbox_id: sandboxId,
      status: 'active',
      started_at: startedAt,
    }).eq('id', session_id).eq('status', 'pending').select('id').maybeSingle();
    if (!started) {
      capture.stop();
      throw new Error('session left pending while the sandbox was being created');
    }
    const deadline = deadlineMs({ started_at: startedAt, duration_minutes: session.duration_minutes });
    activeSandboxes.set(session_id, { sandbox, capture, deadline });
    scheduleDeadline(session_id, deadline);
    scheduleCurveball(session_id, curveballDueMs({ started_at: startedAt, challenges: challenge }), false);
    created = null;

    await supabase.from('events').insert({
      session_id,
      event_type: 'session_start',
      raw_content: 'Interview session started',
    });

    return Response.json({
      sandbox_id: sandboxId,
      pty_pid: capture.pty.pid,
      status: 'active',
    });
  } catch (error) {
    console.error('[sandbox/create] failed:', error);
    // A half-built sandbox bills until its timeout; kill it. The session stays pending, so the
    // candidate can retry.
    if (created) await created.kill().catch(() => {});
    return Response.json({ error: 'Could not start the interview environment. Try again.' }, { status: 500 });
  }
}

export { activeSandboxes };
