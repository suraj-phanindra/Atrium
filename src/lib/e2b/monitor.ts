import { Sandbox } from 'e2b';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabaseAdmin } from '@/lib/supabase/server';

// Resolves once subscribed; rejects on error or after 15s instead of hanging sandbox setup forever.
function subscribed(channel: RealtimeChannel, ms = 15000) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`realtime subscribe timed out: ${channel.topic}`)), ms);
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') { clearTimeout(timer); resolve(); }
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        clearTimeout(timer);
        reject(new Error(`realtime ${status}: ${channel.topic}`));
      }
    });
  });
}

const IGNORED_PATH = /(^|\/)(node_modules|__pycache__|\.git|\.pytest_cache|\.mypy_cache)(\/|$)|\.pyc$/;

const TERMINAL_FLUSH_MS = 500;
const TERMINAL_MAX_CHUNK = 64 * 1024;

export async function startActivityCapture(
  sandbox: Sandbox,
  sessionId: string,
  size: { cols: number; rows: number } = { cols: 80, rows: 24 },
) {
  const supabase = supabaseAdmin();

  // File changes go to the candidate page over broadcast (it can't read the events table) on every
  // change, so an open tab refreshes each time. The events-table insert stays throttled to
  // 1 per file per 2 minutes, since it only feeds the observer.
  const filesChannel = supabase.channel(`files:${sessionId}`);
  await subscribed(filesChannel);
  const fileEventThrottle = new Map<string, number>();
  const FILE_EVENT_COOLDOWN_MS = 120_000;

  // Recursive: most challenges keep their code in a package directory, and a top-level-only watch
  // recorded none of those edits ("Files changed: 0" for a candidate who fixed two files).
  // Build and cache churn is skipped; edits under .atrium_tests are kept on purpose.
  const watcher = await sandbox.files.watchDir('/home/user/project', async (event) => {
    if (IGNORED_PATH.test(event.name)) return;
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
  }, { timeoutMs: 0, recursive: true });

  // Create terminal broadcast channel ONCE and subscribe before PTY creation
  const terminalChannel = supabase.channel(`terminal:${sessionId}`);
  await subscribed(terminalChannel);

  // Terminal output is broadcast immediately and logged in chunks: at most one insert per 500ms
  // while output flows (a fixed schedule, not a debounce that a chatty process could postpone
  // forever), each capped at the last 64KB so server memory stays bounded.
  let terminalBuffer = '';
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  const flushTerminal = async () => {
    flushTimer = null;
    if (!terminalBuffer) return;
    const raw = terminalBuffer;
    terminalBuffer = '';
    const { error } = await supabase.from('events').insert({
      session_id: sessionId,
      event_type: 'terminal_output',
      raw_content: raw,
    });
    if (error) console.error('[monitor] terminal_output insert failed:', error.message);
  };

  const handle = await sandbox.pty.create({
    cols: size.cols,
    rows: size.rows,
    cwd: '/home/user/project',
    // The SDK default (60s) kills the shell a minute in; the sandbox's own lifetime bounds it.
    timeoutMs: 0,
    onData: async (data: Uint8Array) => {
      const text = new TextDecoder().decode(data);

      // Broadcast immediately for real-time terminal
      await terminalChannel.send({
        type: 'broadcast',
        event: 'terminal_data',
        payload: { data: text },
      });

      terminalBuffer = (terminalBuffer + text).slice(-TERMINAL_MAX_CHUNK);
      if (!flushTimer) flushTimer = setTimeout(flushTerminal, TERMINAL_FLUSH_MS);
    },
  });

  return {
    pty: {
      pid: handle.pid,
      sendInput: (data: string) => sandbox.pty.sendInput(handle.pid, new TextEncoder().encode(data)),
      resize: (cols: number, rows: number) => sandbox.pty.resize(handle.pid, { cols, rows }),
    },
    stop: () => {
      if (flushTimer) clearTimeout(flushTimer);
      flushTerminal();
      sandbox.pty.kill(handle.pid).catch(() => {});
      terminalChannel.unsubscribe();
      filesChannel.unsubscribe();
      watcher.stop();
    },
  };
}
