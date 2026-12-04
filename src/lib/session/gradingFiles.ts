import { isTestFile } from '../e2b/testFiles.ts';

const SAFE_PATH = /^\w[\w.\-/]*$/; // plain names only: these paths are reused in the grading sandbox
const SOURCE = /\.(py|js|jsx|ts|tsx|mjs|cjs)$/;
// Never carried into grading, whoever wrote them: pytest loads conftest.py from the project; these
// names would shadow the test runner or Python's startup hooks; dist-info/egg-info would register a
// pytest plugin from the project; babel/ts/jest config changes how the tests themselves compile.
const NEVER_COPY = new RegExp([
  String.raw`(^|/)(conftest|sitecustomize|usercustomize|pytest|pluggy|py)\.py$`,
  String.raw`^(_pytest|pytest|pluggy)/`,
  String.raw`(^|/)[^/]+\.(dist-info|egg-info)(/|$)`,
  String.raw`\.(pth|egg-link)$`,
  String.raw`(^|/)(babel\.config|jest\.setup|vitest\.config|vite\.config)[^/]*$`,
  String.raw`(^|/)tsconfig[^/]*\.json$`,
].join('|'));
// Dependency manifests and lockfiles always come from the challenge in grading: installing a
// candidate's runs their install scripts (or auto-loads a pytest plugin) before the tests.
export const MANIFEST = /(^|\/)(package\.json|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|\.npmrc|requirements[^/]*\.txt|pyproject\.toml|setup\.py|setup\.cfg|Pipfile(\.lock)?|poetry\.lock)$/;
export const MAX_FILE_BYTES = 200_000;
export const MAX_SNAPSHOT_BYTES = 3_000_000;

// What the stored snapshot (for review) keeps from the candidate's project.
// pristine: tests and runner-affecting files; never the candidate's.
// skip: odd name or too large; listed on the report.
export function snapshotDecision(rel: string, size: number): 'store' | 'pristine' | 'skip' {
  if (isTestFile(rel) || NEVER_COPY.test(rel)) return 'pristine';
  if (!SAFE_PATH.test(rel) || rel.includes('..') || size > MAX_FILE_BYTES) return 'skip';
  return 'store';
}

// What grading uses from the snapshot. The candidate's code always counts, and so do files they
// added. A challenge file that isn't code (data the tests may compare against, config) and any
// dependency manifest keep the challenge's version; changed ones are listed as not applied.
// editable: challenge files the candidate is meant to change (a write-up, eval cases), which count.
export function forGrading(files: Record<string, string>, original: Record<string, string>, editable: (path: string) => boolean = () => false) {
  const graded: Record<string, string> = {};
  const notApplied: string[] = [];
  for (const [path, text] of Object.entries(files)) {
    const keepOriginal = !editable(path) && (MANIFEST.test(path) || (!SOURCE.test(path) && path in original));
    if (!keepOriginal) graded[path] = text;
    else if (original[path] !== text) notApplied.push(path);
  }
  return { graded, notApplied };
}

// Candidate code runs inside the test process, so it can still forge a result (e.g. read the report
// path from /proc/self/cmdline, write a fake report, and exit). That can't be prevented without
// separating the harness from the code under test, but it needs code that ordinary solutions never
// contain. Flag it for the interviewer to review in the stored snapshot.
const TAMPER_PATTERNS: [RegExp, string][] = [
  [/\bos\._exit\b/, 'os._exit'],
  [/\/proc\/self/, '/proc/self'],
  [/\b_pytest\b|\bpytest_(runtest|sessionfinish|collection|configure|terminal_summary)\w*/, 'pytest internals'],
  [/sys\.modules\s*\[\s*['"](pytest|_pytest|pluggy)/, 'replaces the test runner module'],
  [/junit|outputFile|testResults/i, 'test report'],
  [/process\.reallyExit|process\.kill\(\s*process\.pid/, 'process exit'],
  [/\.atrium_tests/, 'reads the hidden tests'],
];

export function tamperSignals(files: Record<string, string>): string[] {
  const flags: string[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (!SOURCE.test(path)) continue;
    const hits = TAMPER_PATTERNS.filter(([re]) => re.test(text)).map(([, label]) => label);
    if (hits.length) flags.push(`${path} (${hits.join(', ')})`);
  }
  return flags;
}
