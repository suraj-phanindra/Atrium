// Test and test-config files: hidden from the candidate's file tree, and never copied from the
// candidate's sandbox into the grading sandbox (those always come from the challenge as written).
const TEST_FILE_PATTERNS = [
  /^test_/,           // test_main.py
  /_test\./,          // main_test.py
  /\.test\./,         // main.test.js
  /\.spec\./,         // main.spec.ts
  /^tests\//,         // tests/ directory
  /^__tests__\//,     // __tests__/ directory
  /^\.atrium/,      // internal config
  /conftest\.py$/,    // pytest fixtures
  /jest\.config/,     // jest config
  /pytest\.ini$/,     // pytest config
  /\.pytest_cache/,   // pytest cache
];

export function isTestFile(path: string): boolean {
  const filename = path.includes('/') ? path.split('/').pop()! : path;
  return TEST_FILE_PATTERNS.some(p => p.test(filename) || p.test(path));
}
