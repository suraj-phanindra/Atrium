import { Sandbox } from 'e2b';
import { getOrReconnectSandbox } from '../create/route';
import { supabaseAdmin, sessionHasStatus } from '@/lib/supabase/server';
import { exec, testStatusOf, detectTestCommand, type TestStatus } from '@/lib/e2b/exec';
import { isTestFile } from '@/lib/e2b/testFiles';
import { configOf } from '@/lib/challenge/config';

// The program to run, if the challenge has one: a start/dev script, a conventional entry file, or
// the only top-level source file. Never a test file (those are hidden in .atrium_tests), and
// nothing for a library-style challenge, where Run just runs the tests.
function detectRunCommand(generatedFiles: Record<string, string>): string | null {
  if (generatedFiles['package.json']) {
    try {
      const pkg = JSON.parse(generatedFiles['package.json']);
      if (pkg.scripts?.start) return 'cd /home/user/project && npm start';
      if (pkg.scripts?.dev) return 'cd /home/user/project && npm run dev';
    } catch { /* ignore parse errors */ }
  }
  const files = Object.keys(generatedFiles).filter(f => !isTestFile(f));
  const runners: [RegExp, string, string[]][] = [
    [/\.py$/, 'python', ['main.py', 'app.py', '__main__.py']],
    [/\.ts$/, 'npx tsx', ['index.ts', 'main.ts']],
    [/\.js$/, 'node', ['index.js', 'main.js']],
  ];
  for (const [ext, runner, entries] of runners) {
    const ofType = files.filter(f => ext.test(f));
    if (!ofType.length) continue;
    const entry = entries.find(e => ofType.includes(e));
    const topLevel = ofType.filter(f => !f.includes('/'));
    const target = entry ?? (topLevel.length === 1 ? topLevel[0] : null);
    return target ? `cd /home/user/project && ${runner} ${target}` : null;
  }
  return null;
}

export async function POST(req: Request) {
  try {
    const { session_id } = await req.json();
    if (!session_id) {
      return Response.json({ error: 'session_id required' }, { status: 400 });
    }
    if (!(await sessionHasStatus(session_id, 'active'))) {
      return Response.json({ error: 'No active interview session' }, { status: 403 });
    }

    const supabase = supabaseAdmin();

    // Fetch challenge files (needed for both run command detection and test detection)
    let challengeFiles: Record<string, string> = {};
    let configured: string | undefined;
    const { data: session } = await supabase
      .from('sessions')
      .select('challenge_id')
      .eq('id', session_id)
      .single();

    if (session?.challenge_id) {
      const { data: challenge } = await supabase
        .from('challenges')
        .select('generated_files, config')
        .eq('id', session.challenge_id)
        .single();
      challengeFiles = challenge?.generated_files || {};
      configured = configOf(challenge).run_command;
    }

    // The command always comes from the challenge, never the request: a client-supplied command
    // would run outside the terminal and never be captured.
    const runCommand = configured ? `cd /home/user/project && ${configured}` : detectRunCommand(challengeFiles);

    const sandboxInfo = await getOrReconnectSandbox(session_id);
    const sandbox = sandboxInfo?.sandbox as Sandbox | undefined;
    if (!sandbox) {
      return Response.json({ error: 'No active sandbox' }, { status: 404 });
    }

    // A crashing program is a result to show the candidate, not a server error.
    // A configured command may call a model several times (Kettleby's samples), so it gets longer.
    const result = runCommand ? await exec(sandbox, runCommand, configured ? 120_000 : 30_000) : null;

    // Run the tests if the challenge has them. A failing suite exits non-zero: that is "failed",
    // not a timeout, and never counts as passing.
    let testOutput = '';
    let testStatus: TestStatus = 'not_run';
    const testCmd = detectTestCommand(challengeFiles)?.cmd;
    if (testCmd) {
      const check = await exec(sandbox, 'ls /home/user/project/.atrium_tests/ 2>/dev/null | head -1', 5000);
      if (check.stdout.trim()) {
        const tests = await exec(sandbox, testCmd, 60000);
        testStatus = testStatusOf(tests);
        testOutput = tests.timedOut
          ? 'Tests timed out after 60s.'
          : [tests.stdout, tests.stderr].filter(Boolean).join('\n');
      }
    }

    // One event per Run, with the test result first: whether and how the candidate tested is
    // evidence for the evaluation (the 200-character excerpt it sees starts with the verdict).
    const programOutput = result
      ? (result.timedOut ? 'Program timed out after 30s.' : [result.stdout, result.stderr].filter(Boolean).join('\n'))
      : '';
    const testSummary = testOutput.split('\n').filter(l => /\b(passed|failed|error)\b/i.test(l)).at(-1) ?? '';
    const { error: runEventError } = await supabase.from('events').insert({
      session_id,
      event_type: 'code_run',
      raw_content: [
        `Tests: ${testStatus}${testSummary ? ` (${testSummary.replace(/=+/g, '').trim()})` : ''}`,
        runCommand ? `Program (${runCommand.replace('cd /home/user/project && ', '')}): exit ${result?.exitCode ?? 'timeout'}\n${programOutput}` : '',
      ].filter(Boolean).join('\n').slice(0, 20000),
      metadata: { command: runCommand, exit_code: result?.exitCode ?? null, test_status: testStatus },
    });
    if (runEventError) console.error('[run] code_run event insert failed:', runEventError.message);

    return Response.json({
      stdout: result?.stdout ?? '',
      stderr: result?.stderr ?? '',
      exitCode: result?.exitCode ?? null,
      timedOut: result?.timedOut ?? false,
      command: runCommand,
      testOutput,
      testStatus,
      testsPassed: testStatus === 'passed',
    });
  } catch (error: any) {
    console.error('[run] failed:', error);
    return Response.json({ error: 'Run failed. Try again.' }, { status: 500 });
  }
}
