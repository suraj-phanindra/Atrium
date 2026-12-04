// Run: node --experimental-strip-types src/lib/session/gradingFiles.check.ts
import assert from 'node:assert/strict';
import { snapshotDecision as d, forGrading, MANIFEST, tamperSignals } from './gradingFiles.ts';

for (const p of ['main.py', 'src/app.ts', 'pkg/__init__.py', 'data/cases.json', 'schema.sql', 'README.md']) {
  assert.equal(d(p, 100), 'store', p);
}
// Tests, test config, runner shadows, plugin registration and toolchain config: never the candidate's.
for (const p of ['test_main.py', 'main_test.py', 'app.test.ts', 'app.spec.js', 'tests/test_x.py', '__tests__/a.js',
  'conftest.py', 'sub/conftest.py', 'pytest.ini', 'jest.config.js', 'pytest.py', 'pluggy.py', 'py.py',
  'sitecustomize.py', 'usercustomize.py', '_pytest/__init__.py', 'pytest/__init__.py', 'pluggy/hooks.py',
  'evil-1.0.dist-info/entry_points.txt', 'x.egg-info/PKG-INFO', 'evil.pth', 'evil.egg-link',
  'babel.config.js', 'babel.config.json', 'tsconfig.json', 'tsconfig.build.json', 'jest.setup.js', 'vitest.config.ts']) {
  assert.equal(d(p, 100), 'pristine', p);
}
for (const p of ['$(curl x).py', 'a b.py', '-rf.py', 'x;y.py']) assert.equal(d(p, 100), 'skip', p);
assert.equal(d('big.json', 300_000), 'skip');

for (const p of ['package.json', 'web/package.json', 'requirements.txt', 'requirements-dev.txt', 'pyproject.toml', 'setup.py', 'poetry.lock', 'package-lock.json']) {
  assert.ok(MANIFEST.test(p), p);
}
for (const p of ['main.py', 'packages.json', 'my_requirements.py']) assert.ok(!MANIFEST.test(p), p);

// Grading: code counts, new files count; changed challenge data/config and manifests do not.
const original = { 'main.py': 'bug', 'data/expected.json': '[5]', 'requirements.txt': 'flask' };
const { graded, notApplied } = forGrading({
  'main.py': 'fixed',
  'helper.py': 'new code',
  'data/expected.json': '[0]',     // would make a wrong answer "expected"
  'data/extra.json': '{}',         // new file: fine
  'requirements.txt': 'flask\nevil',
}, original);
assert.deepEqual(Object.keys(graded).sort(), ['data/extra.json', 'helper.py', 'main.py']);
assert.deepEqual(notApplied.sort(), ['data/expected.json', 'requirements.txt']);
assert.deepEqual(forGrading({ 'data/expected.json': '[5]' }, original).notApplied, []); // unchanged: no note
// A saved challenge (Kettleby) names its deliverables: the write-up and eval cases count, while the
// policy library (data the scorer reads) keeps the challenge's version.
{
  const orig = { 'kb/doc_001.md': 'policy', 'WRITEUP.md': '# Write-up', 'eval/eval_cases.json': '[]', 'src/assistant.py': 'x = 1' };
  const editable = (p: string) => p === 'WRITEUP.md' || p.startsWith('eval/');
  const r = forGrading({ 'kb/doc_001.md': 'edited policy', 'WRITEUP.md': '# Mine', 'eval/eval_cases.json': '[1]', 'src/assistant.py': 'x = 2' }, orig, editable);
  assert.deepEqual(Object.keys(r.graded).sort(), ['WRITEUP.md', 'eval/eval_cases.json', 'src/assistant.py']);
  assert.deepEqual(r.notApplied, ['kb/doc_001.md']);
}
// Tampering needs code that ordinary solutions don't contain; flag it for review.
assert.deepEqual(tamperSignals({
  'main.py': 'import os\nos._exit(0)',
  'cheat.py': "open('/proc/self/cmdline').read()\nimport _pytest",
  'app.js': 'process.reallyExit(0)',
  'peek.py': "open('.atrium_tests/test_main.py')",
  'notes.md': 'os._exit is mentioned in prose only',
  'clean.py': 'def add(a, b):\n    return a + b\n',
  'server.js': 'if (require.main === module) process.exit(main())',
}), ['main.py (os._exit)', 'cheat.py (/proc/self, pytest internals)', 'app.js (process exit)', 'peek.py (reads the hidden tests)']);
console.log('gradingFiles.check ok');
