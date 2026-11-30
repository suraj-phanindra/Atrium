import { Sandbox } from 'e2b';
import { getOrReconnectSandbox } from '../create/route';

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

function isTestFile(path: string): boolean {
  const filename = path.includes('/') ? path.split('/').pop()! : path;
  return TEST_FILE_PATTERNS.some(p => p.test(filename) || p.test(path));
}

async function listFiles(sandbox: Sandbox): Promise<string[]> {
  const result = await sandbox.commands.run(
    'find /home/user/project -type f -not -path "*/node_modules/*" -not -path "*/.*" | sort',
    { timeoutMs: 5000 }
  );
  if (!result.stdout) return [];
  return result.stdout
    .split('\n')
    .filter(Boolean)
    .map((f: string) => f.replace('/home/user/project/', ''))
    .filter(f => !isTestFile(f));
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const sessionId = url.searchParams.get('session_id');
    const filePath = url.searchParams.get('path');

    if (!sessionId) {
      return Response.json({ error: 'session_id required' }, { status: 400 });
    }

    // Files only ever come from the live sandbox. Falling back to the starter files would show the
    // candidate stale code, and saving it would overwrite their real work.
    const sandboxInfo = await getOrReconnectSandbox(sessionId);
    if (!sandboxInfo) {
      return Response.json({ error: 'Sandbox unavailable' }, { status: 503 });
    }
    const sandbox = sandboxInfo.sandbox;

    if (filePath) {
      if (isTestFile(filePath)) {
        return Response.json({ error: 'File not found' }, { status: 404 });
      }
      try {
        const content = await sandbox.files.read(`/home/user/project/${filePath}`);
        return Response.json({ path: filePath, content });
      } catch {
        return Response.json({ error: 'File not found' }, { status: 404 });
      }
    }

    return Response.json({ files: await listFiles(sandbox) });
  } catch (error) {
    console.error('[sandbox/files] read failed:', error);
    return Response.json({ error: 'Could not read files' }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  try {
    const { session_id, path, content } = await req.json();
    if (typeof session_id !== 'string' || typeof path !== 'string' || !path || typeof content !== 'string') {
      return Response.json({ error: 'session_id, path, and content required' }, { status: 400 });
    }

    const sandboxInfo = await getOrReconnectSandbox(session_id);
    if (!sandboxInfo) {
      return Response.json({ error: 'No active sandbox' }, { status: 404 });
    }

    await sandboxInfo.sandbox.files.write(`/home/user/project/${path}`, content);
    return Response.json({ success: true, path });
  } catch (error) {
    console.error('[sandbox/files] write failed:', error);
    return Response.json({ error: 'Save failed' }, { status: 500 });
  }
}
