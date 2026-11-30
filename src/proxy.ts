import { NextResponse, type NextRequest } from 'next/server';
import { PASSKEY_COOKIE, passkeyToken } from '@/lib/passkey';

// Interviewer-only surfaces. Candidate pages and their sandbox/tutor APIs stay open:
// candidates only get a session link, never the passkey.
const PAGES = [/^\/interview\/setup(\/|$)/, /^\/sessions(\/|$)/, /^\/interview\/[^/]+\/dashboard(\/|$)/];
const APIS = [/^\/api\/(chat|upload|fetch-docs)(\/|$)/, /^\/api\/sessions\/[^/]+\/end(\/|$)/];

function isProtectedApi(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl;
  if (APIS.some(r => r.test(pathname))) return true;
  // Listing or creating sessions is interviewer-only; reading one session by id is what candidate pages do.
  return pathname === '/api/sessions' && (req.method !== 'GET' || !searchParams.get('id'));
}

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const api = isProtectedApi(req);
  if (!api && !PAGES.some(r => r.test(pathname))) return NextResponse.next();

  // Fail closed: with no ATRIUM_PASSKEY configured, nothing unlocks.
  const secret = process.env.ATRIUM_PASSKEY;
  if (secret && req.cookies.get(PASSKEY_COOKIE)?.value === (await passkeyToken(secret))) {
    return NextResponse.next();
  }

  if (api) return NextResponse.json({ error: 'Passkey required' }, { status: 401 });
  const unlock = new URL('/unlock', req.url);
  unlock.searchParams.set('next', pathname);
  return NextResponse.redirect(unlock);
}

export const config = { matcher: ['/interview/:path*', '/sessions/:path*', '/api/:path*'] };
