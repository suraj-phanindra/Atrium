import { getOrReconnectSandbox, forceReconnectSandbox } from '../create/route';

export async function POST(req: Request) {
  try {
    const { session_id, data, cols, rows } = await req.json();
    if (typeof session_id !== 'string' || typeof data !== 'string') {
      return Response.json({ error: 'session_id and data required' }, { status: 400 });
    }
    // The client's terminal size, used if this request has to start a new shell.
    const size = Number.isInteger(cols) && Number.isInteger(rows) && cols > 0 && rows > 0 && cols <= 1000 && rows <= 1000
      ? { cols, rows } : undefined;

    let sandboxInfo = await getOrReconnectSandbox(session_id, size);
    if (!sandboxInfo) {
      return Response.json({ error: 'No active sandbox' }, { status: 404 });
    }

    try {
      await sandboxInfo.capture.pty.sendInput(data);
    } catch {
      // The PTY is gone: replace it and retry once.
      sandboxInfo = await forceReconnectSandbox(session_id, size);
      if (!sandboxInfo) {
        return Response.json({ error: 'Sandbox reconnection failed' }, { status: 503 });
      }
      await sandboxInfo.capture.pty.sendInput(data);
    }

    // A replacement PTY starts at the last known size (80x24 after a server restart). Tell the
    // client once, so it resends its real size.
    const reconnected = !!sandboxInfo.reconnected;
    sandboxInfo.reconnected = false;
    return Response.json({ success: true, reconnected });
  } catch (error) {
    console.error('[sandbox/input] failed:', error);
    return Response.json({ error: 'Input failed' }, { status: 500 });
  }
}
