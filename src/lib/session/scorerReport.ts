// Turns Kettleby's scorer output (run.json from scoring/score.py) into the report card's score.
// Part 2 (the eval, 4 points) isn't here: scoring it needs the broken assistants from the
// restricted bundle, which Atrium doesn't have. The candidate's eval cases stay in the snapshot.
export interface ChallengeScore {
  points: number;
  max: number;
  parts: { name: string; points: number; max: number; detail?: string }[];
  not_scored?: string;
  model_calls?: number;
  isolation?: string;
}

export function kettlebyScore(run: any): ChallengeScore | null {
  const s = run?.summary;
  if (!s || typeof s.p1_net !== 'number' || typeof s.p3_passed !== 'number') return null;
  return {
    // The same total HackerRank counted: Part 1 clamped to 0..12, plus Part 3 tasks passed.
    points: (s.p1_clamped ?? Math.max(0, Math.min(12, s.p1_net))) + s.p3_passed,
    max: 16,
    parts: [
      { name: 'Part 1: customer questions', points: s.p1_net, max: 12, detail: `${s.p1_right} right, ${s.p1_zero} no credit, ${s.p1_wrong} wrong (each wrong answer costs a point)` },
      { name: 'Part 3: returns agent', points: s.p3_passed, max: 4 },
    ],
    not_scored: 'Part 2 (the eval, 4 points) is scored offline from eval/eval_cases.json in the final code.',
    model_calls: s.calls,
    isolation: run.meta?.isolation,
  };
}
