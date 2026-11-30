// Run: node --experimental-strip-types src/lib/e2b/testReport.check.ts
import assert from 'node:assert/strict';
import { statusFromReport as s } from './testReport.ts';

const junit = (a: string) => `<?xml version="1.0"?><testsuites name="pytest tests"><testsuite name="pytest" ${a} time="0.1"></testsuite></testsuites>`;
assert.equal(s('junit', junit('errors="0" failures="0" skipped="0" tests="3"')), 'passed');
assert.equal(s('junit', junit('errors="0" failures="1" skipped="0" tests="3"')), 'failed');
assert.equal(s('junit', junit('errors="1" failures="0" skipped="0" tests="3"')), 'failed');
assert.equal(s('junit', junit('errors="0" failures="0" skipped="3" tests="3"')), 'failed'); // all skipped
assert.equal(s('junit', junit('errors="0" failures="0" skipped="0" tests="0"')), 'failed'); // nothing ran
assert.equal(s('junit', null), 'failed');      // os._exit(0) before pytest wrote a report
assert.equal(s('junit', 'garbage'), 'failed');

const jest = (o: object) => JSON.stringify({ success: true, numTotalTests: 2, numPassedTests: 2, numFailedTests: 0, numPendingTests: 0, numRuntimeErrorTestSuites: 0, ...o });
assert.equal(s('jest', jest({})), 'passed');
assert.equal(s('jest', jest({ numFailedTests: 1, numPassedTests: 1, success: false })), 'failed');
assert.equal(s('jest', jest({ numPendingTests: 2, numPassedTests: 0 })), 'failed');
assert.equal(s('jest', jest({ numTotalTests: 0, numPassedTests: 0 })), 'failed');
assert.equal(s('jest', null), 'failed');       // process.exit(0) before jest wrote a report
console.log('testReport.check ok');
