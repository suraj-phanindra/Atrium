import { Sandbox } from 'e2b';

// No API keys inside the sandbox. By default there is no AI tooling either: candidates get the
// hint-only tutor panel, which runs server-side. A saved challenge can turn on Claude Code (opts.agent),
// which reaches the model through Atrium's metered proxy with a per-session token in opts.envs.
// (The sandbox has internet and sudo, so a candidate could still install a tool with their own
// key; that shows up in the terminal log.)
export async function createInterviewSandbox(
  challengeFiles: Record<string, string>,
  challengeReadme: string,
  timeoutMs = 60 * 60 * 1000, // E2B caps this account at 1 hour anyway
  opts: { envs?: Record<string, string>; agent?: boolean } = {},
): Promise<{ sandboxId: string; sandbox: Sandbox }> {
  const sandbox = await Sandbox.create('base', { timeoutMs, envs: opts.envs });
  try {
    if (opts.agent) {
      await sandbox.commands.run('npm install -g @anthropic-ai/claude-code', { timeoutMs: 180_000 });
      // Skip the first-run theme picker and the folder-trust prompt for the project.
      await sandbox.files.write('/home/user/.claude.json', JSON.stringify({
        hasCompletedOnboarding: true,
        projects: { '/home/user/project': { hasTrustDialogAccepted: true } },
      }));
    }
    // Create project directory and write challenge files
    await sandbox.commands.run('mkdir -p /home/user/project');
    for (const [path, content] of Object.entries(challengeFiles)) {
      // No shell here: in the grading sandbox these paths come from the candidate.
      const dir = path.includes('/') ? path.substring(0, path.lastIndexOf('/')) : '';
      if (dir) await sandbox.files.makeDir(`/home/user/project/${dir}`);
      await sandbox.files.write(`/home/user/project/${path}`, content);
    }
    await sandbox.files.write('/home/user/project/README.md', challengeReadme);

    // Install dependencies
    if (challengeFiles['package.json']) {
      await sandbox.commands.run('cd /home/user/project && npm install', { timeoutMs: 120000 });
    }
    if (challengeFiles['requirements.txt']) {
      await sandbox.commands.run('cd /home/user/project && pip install -r requirements.txt', { timeoutMs: 120000 });
    }
    // Ensure test runner is available
    const hasPython = Object.keys(challengeFiles).some(f => f.endsWith('.py'));
    if (hasPython) {
      await sandbox.commands.run('pip install pytest 2>/dev/null', { timeoutMs: 30000 });
    }

    // Move test files to hidden directory so candidate can't see them
    await sandbox.commands.run(
      'mkdir -p /home/user/project/.atrium_tests && ' +
      'cd /home/user/project && ' +
      'for f in test_* *_test.* *.test.* *.spec.* conftest.py pytest.ini jest.config*; do ' +
      '  [ -e "$f" ] && mv "$f" .atrium_tests/; ' +
      'done; ' +
      '[ -d tests ] && mv tests .atrium_tests/tests; ' +
      '[ -d __tests__ ] && mv __tests__ .atrium_tests/__tests__; true'
    );
  } catch (e) {
    await sandbox.kill().catch(() => {}); // a half-built sandbox bills until its timeout
    throw e;
  }

  return { sandboxId: sandbox.sandboxId, sandbox };
}
