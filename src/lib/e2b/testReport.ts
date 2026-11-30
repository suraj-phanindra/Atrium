import type { TestStatus } from './exec.ts';

// Grading reads the runner's own report, not its exit code: candidate code runs inside the test
// process and can end it with exit code 0 (os._exit(0), process.exit(0)) before any test runs.
// Passed means the report exists, ran at least one test, and every test passed (no failures,
// errors or skips).
export function statusFromReport(kind: 'junit' | 'jest', report: string | null): TestStatus {
  if (!report) return 'failed';
  if (kind === 'junit') {
    const tag = report.match(/<testsuite\s[^>]*>/)?.[0];
    if (!tag) return 'failed';
    const n = (attr: string) => Number(tag.match(new RegExp(`\\s${attr}="(\\d+)"`))?.[1] ?? NaN);
    const [tests, failures, errors, skipped] = ['tests', 'failures', 'errors', 'skipped'].map(n);
    return tests > 0 && failures === 0 && errors === 0 && skipped === 0 ? 'passed' : 'failed';
  }
  try {
    const r = JSON.parse(report);
    const ok = r.success === true && r.numTotalTests > 0 && r.numFailedTests === 0
      && r.numPendingTests === 0 && r.numRuntimeErrorTestSuites === 0 && r.numPassedTests === r.numTotalTests;
    return ok ? 'passed' : 'failed';
  } catch {
    return 'failed';
  }
}
