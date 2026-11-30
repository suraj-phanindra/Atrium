const HIRING_SIGNALS = ['strong_yes', 'yes', 'lean_yes', 'lean_no', 'no', 'strong_no'];
const clamp10 = (n: unknown) => Math.min(10, Math.max(0, Number(n) || 0));

// The model scores each criterion; the overall score is computed here from those scores and
// their weights, so it always matches the breakdown the interviewer sees.
export function normalizeSummary(raw: any): Record<string, any> {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.rubric_scores) || !raw.rubric_scores.length) {
    throw new Error('summary has no rubric scores');
  }
  const rubric_scores = raw.rubric_scores.map((r: any) => ({
    ...r,
    weight: Math.max(0, Number(r?.weight) || 0),
    score: clamp10(r?.score),
  }));
  const totalWeight = rubric_scores.reduce((s: number, r: any) => s + r.weight, 0);
  const overall = totalWeight
    ? rubric_scores.reduce((s: number, r: any) => s + r.score * r.weight, 0) / totalWeight
    : rubric_scores.reduce((s: number, r: any) => s + r.score, 0) / rubric_scores.length;
  return {
    ...raw,
    rubric_scores,
    overall_score: Math.round(overall * 10) / 10,
    hiring_signal: HIRING_SIGNALS.includes(raw.hiring_signal) ? raw.hiring_signal : 'unknown',
  };
}
