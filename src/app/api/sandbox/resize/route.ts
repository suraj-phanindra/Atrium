import { getOrReconnectSandbox } from '../create/route';

export async function POST(req: Request) {
  try {
    const { session_id, cols, rows } = await req.json();
    if (typeof session_id !== 'string' || !Number.isInteger(cols) || !Number.isInteger(rows)
      || cols < 1 || rows < 1 || cols > 1000 || rows > 1000) {
      return Response.json({ error: 'session_id, cols, rows required' }, { status: 400 });
    }

    const sandboxInfo = await getOrReconnectSandbox(session_id);
    if (!sandboxInfo) {
      return Response.json({ error: 'No active sandbox' }, { status: 404 });
    }

    await sandboxInfo.capture.pty.resize(cols, rows);
    sandboxInfo.size = { cols, rows };
    sandboxInfo.reconnected = false; // the PTY now has the client's real size
    return Response.json({ success: true });
  } catch (error) {
    console.error('[sandbox/resize] failed:', error);
    return Response.json({ error: 'Resize failed' }, { status: 500 });
  }
}
