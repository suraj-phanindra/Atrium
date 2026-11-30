import { getOrReconnectSandbox, forceReconnectSandbox } from '../create/route';

export async function POST(req: Request) {
  try {
    const { session_id, data } = await req.json();
    if (typeof session_id !== 'string' || typeof data !== 'string') {
      return Response.json({ error: 'session_id and data required' }, { status: 400 });
    }

    let sandboxInfo = await getOrReconnectSandbox(session_id);
    if (!sandboxInfo) {
      return Response.json({ error: 'No active sandbox' }, { status: 404 });
    }

    try {
      await sandboxInfo.capture.pty.sendInput(data);
    } catch {
      // The PTY is gone: replace it and retry once.
      sandboxInfo = await forceReconnectSandbox(session_id);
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
