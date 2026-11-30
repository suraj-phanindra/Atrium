import { Sandbox } from 'e2b';
import { supabaseAdmin } from '@/lib/supabase/server';

export async function startActivityCapture(sandbox: Sandbox, sessionId: string) {
  const supabase = supabaseAdmin();

  // File changes go to the candidate page over broadcast (it can't read the events table) on every
  // change, so an open tab refreshes each time. The events-table insert stays throttled to
  // 1 per file per 2 minutes, since it only feeds the observer.
  const filesChannel = supabase.channel(`files:${sessionId}`);
  await new Promise<void>((resolve) => {
    filesChannel.subscribe((status) => {
      if (status === 'SUBSCRIBED') resolve();
    });
  });
  const fileEventThrottle = new Map<string, number>();
  const FILE_EVENT_COOLDOWN_MS = 120_000;

  const watcher = await sandbox.files.watchDir('/home/user/project', async (event) => {
    await filesChannel.send({ type: 'broadcast', event: 'file_change', payload: { name: event.name } });

    const now = Date.now();
    const lastEmit = fileEventThrottle.get(event.name) || 0;
    if (now - lastEmit < FILE_EVENT_COOLDOWN_MS) return;
    fileEventThrottle.set(event.name, now);

    await supabase.from('events').insert({
      session_id: sessionId,
      event_type: 'file_change',
      raw_content: JSON.stringify(event),
      metadata: { type: event.type, name: event.name },
    });
  }, { timeoutMs: 0 });

  // Create terminal broadcast channel ONCE and subscribe before PTY creation
  const terminalChannel = supabase.channel(`terminal:${sessionId}`);
  await new Promise<void>((resolve) => {
    terminalChannel.subscribe((status) => {
      if (status === 'SUBSCRIBED') resolve();
    });
  });

  // PTY (bidirectional terminal) - debounce DB writes, broadcast immediately
  let terminalBuffer = '';
  let flushTimeout: ReturnType<typeof setTimeout> | null = null;

  const handle = await sandbox.pty.create({
    cols: 80,
    rows: 24,
    cwd: '/home/user/project',
    onData: async (data: Uint8Array) => {
      const text = new TextDecoder().decode(data);

      // Broadcast immediately for real-time terminal
      await terminalChannel.send({
        type: 'broadcast',
        event: 'terminal_data',
        payload: { data: text },
      });

      // Debounce DB writes: batch 500ms of output into one event
      terminalBuffer += text;
      if (flushTimeout) clearTimeout(flushTimeout);
      flushTimeout = setTimeout(async () => {
        if (terminalBuffer) {
          await supabase.from('events').insert({
            session_id: sessionId,
            event_type: 'terminal_output',
            raw_content: terminalBuffer,
          });
          terminalBuffer = '';
        }
      }, 500);
    },
  });

  return {
    pty: {
      pid: handle.pid,
      sendInput: (data: string) => sandbox.pty.sendInput(handle.pid, new TextEncoder().encode(data)),
      resize: (cols: number, rows: number) => sandbox.pty.resize(handle.pid, { cols, rows }),
    },
    stop: () => {
      terminalChannel.unsubscribe();
      filesChannel.unsubscribe();
      watcher.stop();
    },
  };
}
