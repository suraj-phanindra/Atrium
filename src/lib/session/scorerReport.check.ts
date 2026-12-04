// node --experimental-strip-types src/lib/session/scorerReport.check.ts
import assert from 'node:assert/strict';
import { kettlebyScore } from './scorerReport.ts';

// Shape written by score.py: net Part 1 can go negative; the total clamps it like HackerRank did.
const run = { summary: { p1_net: -2, p1_clamped: 0, p1_right: 3, p1_zero: 2, p1_wrong: 5, p3_passed: 3, calls: 30 }, meta: { isolation: 'user, pid and network namespace' } };
const s = kettlebyScore(run)!;
assert.equal(s.points, 3);
assert.equal(s.max, 16);
assert.equal(s.parts[0].points, -2);
assert.equal(s.parts[1].points, 3);
assert.equal(s.isolation, 'user, pid and network namespace');

assert.equal(kettlebyScore({ summary: { p1_net: 12, p1_clamped: 12, p1_right: 12, p1_zero: 0, p1_wrong: 0, p3_passed: 4 } })!.points, 16);
// No report, or a report without the numbers, is no score (never a made-up zero).
assert.equal(kettlebyScore(null), null);
assert.equal(kettlebyScore({ summary: { p1_net: '5' } }), null);
console.log('scorerReport ok');
