'use client';

import { useEffect, useRef } from 'react';

interface TerminalProps {
  sessionId: string;
}

export default function TerminalComponent({ sessionId }: TerminalProps) {
  const termRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!termRef.current) return;

    // Torn down in reverse creation order. If the component unmounts mid-setup, setup stops at
    // its next checkpoint and whatever it already created is still disposed.
    let disposed = false;
    const disposers: (() => void)[] = [];
    const dispose = () => { while (disposers.length) disposers.pop()!(); };

    (async () => {
      const { Terminal } = await import('@xterm/xterm');
      const { FitAddon } = await import('@xterm/addon-fit');
      const { createClient } = await import('@/lib/supabase/client');

      if (disposed || !termRef.current) return;
      const el = termRef.current;

      const term = new Terminal({
        cursorBlink: true,
        fontSize: 13,
        fontFamily: "'JetBrains Mono', Menlo, Monaco, 'Courier New', monospace",
        theme: {
          background: '#09090b',
          foreground: '#a9b1d6',
          cursor: '#c0caf5',
          selectionBackground: '#3b82f640',
        },
        scrollback: 5000,
      });
      disposers.push(() => term.dispose());

      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);
      term.open(el);

      // Resize the PTY only when the size actually changes: every resize makes bash redraw its
      // prompt, and a hidden pane measures 0x0.
      let lastSize = '';
      const syncSize = async () => {
        if (disposed || !el.offsetWidth || !el.offsetHeight) return;
        try {
          fitAddon.fit();
        } catch { return; }
        const size = `${term.cols}x${term.rows}`;
        if (!term.cols || !term.rows || size === lastSize) return;
        lastSize = size;
        await fetch('/api/sandbox/resize', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: sessionId, cols: term.cols, rows: term.rows }),
        }).catch(() => {});
      };

      // Keystrokes must reach the PTY in order. Separate parallel requests arrive scrambled, so
      // send one request at a time and batch whatever is typed meanwhile into the next one.
      // Wired up before the connection setup below so nothing typed during startup is lost
      // (the Ctrl+L after subscribing redraws the line being typed).
      let pending = '';
      let sending = false;
      const sendInput = async (data: string) => {
        pending += data;
        if (sending) return;
        sending = true;
        while (pending && !disposed) {
          const batch = pending;
          pending = '';
          const res = await fetch('/api/sandbox/input', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: sessionId, data: batch, cols: term.cols, rows: term.rows }),
          }).catch(() => null);
          // The server replaced the shell (restart or dead PTY): it starts at the wrong size, so
          // resend ours even though it hasn't changed on this side.
          if (res?.ok && (await res.json().catch(() => null))?.reconnected) {
            lastSize = '';
            syncSize();
          }
        }
        sending = false;
      };
      const input = term.onData(sendInput);
      disposers.push(() => input.dispose());

      // 1. Fit + resize PTY BEFORE subscribing to broadcast.
      //    This triggers SIGWINCH in bash which redraws the prompt.
      //    Since we're not subscribed yet, that noise is discarded
      //    (Supabase broadcast doesn't replay).
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      await syncSize();
      // Let SIGWINCH output flush through broadcast (we miss it — intentional)
      await new Promise(r => setTimeout(r, 400));
      if (disposed) return dispose();

      // 2. NOW subscribe — from this point we only see fresh data
      const supabase = createClient();
      const channel = supabase
        .channel(`terminal:${sessionId}`)
        .on('broadcast', { event: 'terminal_data' }, ({ payload }) => {
          term.write(payload.data);
        });
      disposers.push(() => { channel.unsubscribe(); });

      await new Promise<void>((resolve) => {
        channel.subscribe((status) => {
          if (status === 'SUBSCRIBED') resolve();
        });
      });
      if (disposed) return dispose();

      // 3. Ctrl+L: bash clears screen and draws exactly one prompt (plus anything already typed).
      //    Through the same queue, so it stays ordered with keystrokes.
      sendInput('\f');

      // Refit + resize on container resize (no-op when the size is unchanged)
      const ro = new ResizeObserver(() => { syncSize(); });
      ro.observe(el);
      disposers.push(() => ro.disconnect());
    })();

    return () => {
      disposed = true;
      dispose();
    };
  }, [sessionId]);

  return (
    <div
      ref={termRef}
      className="w-full h-full overflow-hidden bg-[#09090b]"
    />
  );
}
