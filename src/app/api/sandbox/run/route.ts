import { Sandbox } from 'e2b';
import { getOrReconnectSandbox } from '../create/route';
import { supabaseAdmin, sessionHasStatus } from '@/lib/supabase/server';
import { exec, testStatusOf, detectTestCommand, type TestStatus } from '@/lib/e2b/exec';

function detectRunCommand(generatedFiles: Record<string, string>): string {
  const filenames = Object.keys(generatedFiles);

  // Check for package.json with start script
  if (generatedFiles['package.json']) {
    try {
      const pkg = JSON.parse(generatedFiles['package.json']);
      if (pkg.scripts?.start) return 'cd /home/user/project && npm start';
      if (pkg.scripts?.dev) return 'cd /home/user/project && npm run dev';
    } catch { /* ignore parse errors */ }
  }

  // Python
  if (filenames.some(f => f.endsWith('.py'))) {
    const main = filenames.find(f => f === 'main.py' || f === 'app.py');
    return `cd /home/user/project && python ${main || filenames.find(f => f.endsWith('.py'))!}`;
  }

  // TypeScript
  if (filenames.some(f => f.endsWith('.ts'))) {
    const main = filenames.find(f => f === 'index.ts' || f === 'main.ts');
    return `cd /home/user/project && npx tsx ${main || filenames.find(f => f.endsWith('.ts'))!}`;
  }

  // JavaScript
  if (filenames.some(f => f.endsWith('.js'))) {
    const main = filenames.find(f => f === 'index.js' || f === 'main.js');
    return `cd /home/user/project && node ${main || filenames.find(f => f.endsWith('.js'))!}`;
  }

  return 'cd /home/user/project && echo "No runnable file detected"';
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
    const { data: session } = await supabase
      .from('sessions')
      .select('challenge_id')
      .eq('id', session_id)
      .single();

    if (session?.challenge_id) {
      const { data: challenge } = await supabase
        .from('challenges')
        .select('generated_files')
        .eq('id', session.challenge_id)
        .single();
      challengeFiles = challenge?.generated_files || {};
    }

    // The command always comes from the challenge, never the request: a client-supplied command
    // would run outside the terminal and never be captured.
    const runCommand = Object.keys(challengeFiles).length > 0
      ? detectRunCommand(challengeFiles)
      : 'cd /home/user/project && echo "No challenge files found"';

    const sandboxInfo = await getOrReconnectSandbox(session_id);
    const sandbox = sandboxInfo?.sandbox as Sandbox | undefined;
    if (!sandbox) {
      return Response.json({ error: 'No active sandbox' }, { status: 404 });
    }

    // A crashing program is a result to show the candidate, not a server error.
    const result = await exec(sandbox, runCommand, 30000);
    const output = result.timedOut
      ? 'Program timed out after 30s.'
      : [result.stdout, result.stderr].filter(Boolean).join('\n');

    const { error: runEventError } = await supabase.from('events').insert({
      session_id,
      event_type: 'code_run',
      raw_content: output || '(no output)',
      metadata: { command: runCommand, exit_code: result.exitCode, timed_out: result.timedOut },
    });
    if (runEventError) console.error('[run] code_run event insert failed:', runEventError.message);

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

    return Response.json({
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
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
