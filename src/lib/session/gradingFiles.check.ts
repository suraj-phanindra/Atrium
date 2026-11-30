// Run: node --experimental-strip-types src/lib/session/gradingFiles.check.ts
import assert from 'node:assert/strict';
import { classifyProjectFile as c, MANIFEST } from './gradingFiles.ts';

// The candidate's code and data are graded as they left them.
for (const p of ['main.py', 'src/app.ts', 'pkg/__init__.py', 'data/cases.json', 'schema.sql', 'README.md']) {
  assert.equal(c(p, 100), 'copy', p);
}
// Tests, test config and anything that could stand in for the runner come from the challenge.
for (const p of ['test_main.py', 'main_test.py', 'app.test.ts', 'app.spec.js', 'tests/test_x.py', '__tests__/a.js',
  'conftest.py', 'sub/conftest.py', 'pytest.ini', 'jest.config.js', 'pytest.py', 'pluggy.py', 'py.py',
  'sitecustomize.py', 'usercustomize.py', '_pytest/__init__.py', 'pytest/__init__.py', 'pluggy/hooks.py']) {
  assert.equal(c(p, 100), 'pristine', p);
}
// Odd names and large files are left out and reported, never passed to the grading sandbox.
for (const p of ['$(curl x).py', 'a b.py', '-rf.py', 'x;y.py']) assert.equal(c(p, 100), 'skip', p);
assert.equal(c('big.json', 300_000), 'skip');

// Dependency manifests are recognised wherever they sit.
for (const p of ['package.json', 'web/package.json', 'requirements.txt', 'requirements-dev.txt', 'pyproject.toml', 'setup.py', 'poetry.lock', 'package-lock.json']) {
  assert.ok(MANIFEST.test(p), p);
}
for (const p of ['main.py', 'packages.json', 'my_requirements.py']) assert.ok(!MANIFEST.test(p), p);
console.log('gradingFiles.check ok');
