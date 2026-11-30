// E2B caps a sandbox at 1 hour from creation on this account (checked 2026-11-30: a longer timeout
// is accepted but endAt stays at create + 60m). The clock starts after setup (npm/pip installs, up to
// ~5 min) and the server submits 1 min after the limit, so interviews max out
// at 50 minutes. Raise this only after moving to an E2B plan with longer sandboxes.
export const MAX_DURATION_MINUTES = 50;

export function clampDuration(minutes: unknown): number {
  const n = Math.round(Number(minutes));
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_DURATION_MINUTES, Math.max(10, n)) : 45;
}

// The candidate's own auto-submit (which saves unsaved edits first) gets this long before the
// server ends the interview itself.
export const DEADLINE_GRACE_MS = 60_000;

export function deadlineMs(s: { started_at: string | null; duration_minutes: number | null }): number | null {
  return s.started_at ? new Date(s.started_at).getTime() + (s.duration_minutes ?? 45) * 60_000 : null;
}

export function isPastDeadline(s: { started_at: string | null; duration_minutes: number | null }, now = Date.now()) {
  const d = deadlineMs(s);
  return d !== null && now >= d + DEADLINE_GRACE_MS;
}
