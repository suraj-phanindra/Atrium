// E2B caps a sandbox at 1 hour from creation on this account (checked 2026-11-30: a longer timeout
// is accepted but endAt stays at create + 60m). Setup takes a minute or two, so interviews max out
// at 55 minutes. Raise this only after moving to an E2B plan with longer sandboxes.
export const MAX_DURATION_MINUTES = 55;

export function clampDuration(minutes: unknown): number {
  const n = Math.round(Number(minutes));
  return Number.isFinite(n) && n > 0 ? Math.min(MAX_DURATION_MINUTES, Math.max(10, n)) : 45;
}
