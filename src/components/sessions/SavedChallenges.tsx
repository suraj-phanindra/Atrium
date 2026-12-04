'use client';

import { useEffect, useState } from 'react';

interface Saved {
  id: string;
  title: string;
  duration_minutes: number | null;
  rubric_id: string | null;
  has_curveball: boolean;
  curveball_minute: number | null;
}

// Start an interview from a saved challenge (e.g. Kettleby) instead of designing one with the
// Architect. Creates a pending session; the candidate link starts it.
export function SavedChallenges({ onCreated }: { onCreated: (session: any) => void }) {
  const [saved, setSaved] = useState<Saved[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/challenges').then(r => (r.ok ? r.json() : [])).then(d => setSaved(Array.isArray(d) ? d : [])).catch(() => {});
  }, []);

  if (!saved.length) return null;

  const start = async (c: Saved) => {
    setBusy(c.id);
    setError(null);
    try {
      const res = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challenge_id: c.id,
          rubric_id: c.rubric_id,
          candidate_name: names[c.id]?.trim() || null,
          duration_minutes: c.duration_minutes ?? undefined,
        }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || 'Could not create the session');
      onCreated(await res.json());
      setNames(n => ({ ...n, [c.id]: '' }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mb-8">
      <h2 className="text-sm font-medium text-[#a1a1aa] mb-3">Saved challenges</h2>
      <div className="space-y-2">
        {saved.map(c => (
          <div key={c.id} className="flex items-center gap-3 rounded-lg border border-[#1e1e22] bg-[#111114] px-4 py-3">
            <div className="flex-1 min-w-0">
              <div className="text-sm text-[#fafafa] truncate">{c.title}</div>
              <div className="text-[11px] text-[#71717a]">
                {c.duration_minutes ?? 45} min{c.has_curveball && `, curveball at ${c.curveball_minute}:00`}
              </div>
            </div>
            <input
              value={names[c.id] ?? ''}
              onChange={e => setNames(n => ({ ...n, [c.id]: e.target.value }))}
              placeholder="Candidate name"
              className="w-44 px-2.5 py-1.5 text-xs rounded-md bg-[#09090b] border border-[#27272a] text-[#fafafa] placeholder:text-[#52525b]"
            />
            <button
              onClick={() => start(c)}
              disabled={busy === c.id}
              className="px-3 py-1.5 text-xs rounded-md bg-[#3b82f6] text-white hover:bg-[#3b82f6]/90 disabled:opacity-50"
            >
              {busy === c.id ? 'Creating...' : 'Create session'}
            </button>
          </div>
        ))}
      </div>
      {error && <div className="mt-2 text-xs text-[#f87171]">{error}</div>}
    </div>
  );
}
