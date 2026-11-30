const HIRING_SIGNALS = ['strong_yes', 'yes', 'lean_yes', 'lean_no', 'no', 'strong_no'];
const clamp10 = (n: unknown) => Math.min(10, Math.max(0, Number(n) || 0));
const key = (s: unknown) => String(s ?? '').trim().toLowerCase();

export interface Criterion { name: string; weight: number }

// The model scores each criterion; everything else is computed here. Weights and the list of
// criteria come from the rubric in the database, not from the model, so it can't drop a weak
// criterion or reweight the strong one. A criterion scored null had too little evidence: it is
// shown as such and left out of the overall score. A criterion the model skipped entirely fails
// the evaluation (the dashboard offers a retry).
export function normalizeSummary(raw: any, criteria: Criterion[]): Record<string, any> {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.rubric_scores)) {
    throw new Error('summary has no rubric scores');
  }
  if (!criteria.length) throw new Error('rubric has no criteria');
  const byName = new Map(raw.rubric_scores.map((r: any) => [key(r?.criterion), r]));
  const rubric_scores = criteria.map(c => {
    const r: any = byName.get(key(c.name));
    if (!r || !('score' in r)) throw new Error(`criterion not scored: ${c.name}`);
    const insufficient = r.score === null || r.score === undefined;
    return {
      ...r,
      criterion: c.name,
      weight: Math.max(0, Number(c.weight) || 0),
      score: insufficient ? null : clamp10(r.score),
      insufficient_evidence: insufficient,
    };
  });
  const scored = rubric_scores.filter(r => !r.insufficient_evidence);
  const totalWeight = scored.reduce((s, r) => s + r.weight, 0);
  const overall = !scored.length ? null
    : totalWeight ? scored.reduce((s, r) => s + r.score! * r.weight, 0) / totalWeight
    : scored.reduce((s, r) => s + r.score!, 0) / scored.length;
  return {
    ...raw,
    rubric_scores,
    overall_score: overall === null ? null : Math.round(overall * 10) / 10,
    hiring_signal: HIRING_SIGNALS.includes(raw.hiring_signal) ? raw.hiring_signal : 'unknown',
  };
}
