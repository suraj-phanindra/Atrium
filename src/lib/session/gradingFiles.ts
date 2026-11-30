import { isTestFile } from '../e2b/testFiles.ts';

const SAFE_PATH = /^\w[\w.\-/]*$/; // plain names only: these paths are reused in the grading sandbox
// Kept from the challenge, never from the candidate: pytest loads conftest.py from the project,
// and these names would shadow the test runner or Python's startup hooks.
const NEVER_COPY = /(^|\/)(conftest|sitecustomize|usercustomize|pytest|pluggy|py)\.py$|^(_pytest|pytest|pluggy)\//;
export const MAX_FILE_BYTES = 200_000;

// Dependency manifests and lockfiles always come from the challenge in grading: installing a
// candidate's runs their install scripts (or auto-loads a pytest plugin) before the tests, which
// could rewrite the results. Their versions are still in the stored snapshot.
export const MANIFEST = /(^|\/)(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|\.npmrc|requirements[^/]*\.txt|pyproject\.toml|setup\.py|setup\.cfg|Pipfile(\.lock)?|poetry\.lock)$/;


// pristine: always taken from the challenge (tests, test config, runner shadows).
// skip: not carried into grading, and listed on the report.
// copy: the candidate's version is used.
export function classifyProjectFile(rel: string, size: number): 'pristine' | 'skip' | 'copy' {
  if (isTestFile(rel) || NEVER_COPY.test(rel)) return 'pristine';
  if (!SAFE_PATH.test(rel) || rel.includes('..') || size > MAX_FILE_BYTES) return 'skip';
  return 'copy';
}
