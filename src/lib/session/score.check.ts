// Run: node --experimental-strip-types src/lib/session/score.check.ts
import assert from 'node:assert/strict';
import { normalizeSummary } from './score.ts';

const rubric = [{ name: 'Debugging', weight: 30 }, { name: 'Testing', weight: 70 }];

// Overall is the weighted mean of clamped scores, with weights from the rubric, not the model.
const s = normalizeSummary({
  overall_score: 9.9,
  hiring_signal: 'yes',
  rubric_scores: [
    { criterion: 'debugging', weight: 99, score: 8 },
    { criterion: 'Testing ', weight: 1, score: 15 }, // clamped to 10; name matched loosely
  ],
}, rubric);
assert.equal(s.overall_score, 9.4);
assert.deepEqual(s.rubric_scores.map((r: any) => [r.criterion, r.weight, r.score]), [['Debugging', 30, 8], ['Testing', 70, 10]]);
assert.equal(s.hiring_signal, 'yes');

// Dropping a criterion can't inflate the score: it fails the evaluation instead.
assert.throws(() => normalizeSummary({ rubric_scores: [{ criterion: 'Debugging', score: 10 }] }, rubric));

// Unknown signal is not passed through; extra criteria the model invents are ignored.
const t = normalizeSummary({
  hiring_signal: 'hire!!',
  rubric_scores: [{ criterion: 'Debugging', score: 4 }, { criterion: 'Testing', score: 6 }, { criterion: 'Vibes', score: 10 }],
}, rubric);
assert.equal(t.hiring_signal, 'unknown');
assert.equal(t.overall_score, 5.4);
assert.equal(t.rubric_scores.length, 2);

assert.throws(() => normalizeSummary({ overall_score: 10 }, rubric));

// Not enough evidence: null is shown as such and left out of the overall, not counted as 5.
const u = normalizeSummary({ rubric_scores: [{ criterion: 'Debugging', score: 8 }, { criterion: 'Testing', score: null }] }, rubric);
assert.equal(u.overall_score, 8);
assert.equal(u.rubric_scores[1].insufficient_evidence, true);
assert.equal(u.rubric_scores[1].score, null);
const none = normalizeSummary({ rubric_scores: [{ criterion: 'Debugging', score: null }, { criterion: 'Testing', score: null }] }, rubric);
assert.equal(none.overall_score, null);
console.log('score.check ok');
