// Run: node --experimental-strip-types src/lib/session/score.check.ts
import assert from 'node:assert/strict';
import { normalizeSummary } from './score.ts';

// Overall is the weighted mean of the clamped criterion scores, whatever the model claimed.
const s = normalizeSummary({
  overall_score: 9.9,
  hiring_signal: 'yes',
  rubric_scores: [
    { criterion: 'a', weight: 30, score: 8 },
    { criterion: 'b', weight: 70, score: 15 }, // clamped to 10
  ],
});
assert.equal(s.overall_score, 9.4);
assert.equal(s.rubric_scores[1].score, 10);
assert.equal(s.hiring_signal, 'yes');

// Unknown signal is not passed through; zero weights fall back to a plain mean.
const t = normalizeSummary({ hiring_signal: 'hire!!', rubric_scores: [{ weight: 0, score: 4 }, { weight: 0, score: 6 }] });
assert.equal(t.hiring_signal, 'unknown');
assert.equal(t.overall_score, 5);

// No rubric scores means no evaluation (the caller records it as failed).
assert.throws(() => normalizeSummary({ overall_score: 10 }));
console.log('score.check ok');
