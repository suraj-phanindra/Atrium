import { CommandExitError, TimeoutError, type Sandbox } from 'e2b';

export interface ExecResult {
  stdout: string;
  stderr: string;
  exitCode: number | null; // null when the command timed out
  timedOut: boolean;
}

// e2b's commands.run() throws on any non-zero exit. A crashing program or a failing test suite is
// a result, not an error, so keep its output and exit code. Only a timeout is reported as one;
// anything else (sandbox gone, network) still throws.
export async function exec(sandbox: Sandbox, cmd: string, timeoutMs: number): Promise<ExecResult> {
  try {
    const r = await sandbox.commands.run(cmd, { timeoutMs });
    return { stdout: r.stdout, stderr: r.stderr, exitCode: r.exitCode, timedOut: false };
  } catch (e) {
    if (e instanceof CommandExitError) {
      return { stdout: e.stdout, stderr: e.stderr, exitCode: e.exitCode, timedOut: false };
    }
    if (e instanceof TimeoutError) return { stdout: '', stderr: '', exitCode: null, timedOut: true };
    throw e;
  }
}

export type TestStatus = 'passed' | 'failed' | 'timeout' | 'not_run';

export function testStatusOf(r: ExecResult | null): TestStatus {
  if (!r) return 'not_run';
  if (r.timedOut) return 'timeout';
  return r.exitCode === 0 ? 'passed' : 'failed';
}

// pytest without letting the project shadow it: `python -m pytest` puts the project first on
// sys.path, so a candidate's pytest.py or _pytest/ replaced the runner, and a pyproject.toml with
// addopts = "--co" made it collect without running (all three passed a wrong solution). Here the
// project goes on sys.path last, after pytest is loaded, and project config files are ignored.
const PYTEST = `python -c "import os, sys; cwd = os.getcwd(); sys.path = [p for p in sys.path if p not in ('', '.', cwd)]; import pytest; sys.path.append(cwd); sys.exit(pytest.main(['-c', '/dev/null', '--rootdir', cwd, '-p', 'no:cacheprovider', '-v', '.atrium_tests/']))"`;

// Shared by Run and by finalizeSession, so both run the same suite.
export function detectTestCommand(generatedFiles: Record<string, string>): string | null {
  const filenames = Object.keys(generatedFiles);
  if (filenames.some(f => f.endsWith('.py'))) {
    return `cd /home/user/project && ${PYTEST} 2>&1`;
  }
  if (filenames.some(f => f.match(/\.(ts|tsx|js|jsx)$/))) {
    return 'cd /home/user/project && npx jest --roots .atrium_tests/ 2>&1';
  }
  return null;
}
