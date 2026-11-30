import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { PASSKEY_COOKIE, passkeyToken } from '@/lib/passkey';

// Only same-site paths, so ?next= can't bounce someone to another domain. Resolving through
// URL catches the forms browsers treat as cross-site (//x, /\x, tab or newline tricks).
function safeNext(next: unknown) {
  if (typeof next === 'string' && next.startsWith('/')) {
    const url = new URL(next, 'http://atrium.invalid');
    if (url.origin === 'http://atrium.invalid') return url.pathname + url.search;
  }
  return '/interview/setup';
}

// 10 wrong guesses per client IP per 15 minutes. In memory: the app runs on one machine.
// ponytail: per-process counter; move to the DB if Atrium ever runs more than one machine.
const failures = new Map<string, { count: number; resetAt: number }>();
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;

async function unlock(formData: FormData) {
  'use server';
  const next = safeNext(formData.get('next'));
  const h = await headers();
  const ip = h.get('fly-client-ip') ?? h.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const now = Date.now();
  const f = failures.get(ip);
  if (f && f.resetAt > now && f.count >= MAX_FAILURES) {
    redirect(`/unlock?error=locked&next=${encodeURIComponent(next)}`);
  }
  const secret = process.env.ATRIUM_PASSKEY;
  const given = String(formData.get('passkey') ?? '').trim();
  if (!secret || given !== secret) {
    const fresh = !f || f.resetAt <= now;
    failures.set(ip, { count: fresh ? 1 : f.count + 1, resetAt: fresh ? now + WINDOW_MS : f.resetAt });
    redirect(`/unlock?error=1&next=${encodeURIComponent(next)}`);
  }
  failures.delete(ip);
  (await cookies()).set(PASSKEY_COOKIE, await passkeyToken(secret), {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  redirect(next);
}

export default async function UnlockPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const { next, error } = await searchParams;
  return (
    <main className="min-h-screen flex items-center justify-center bg-[#09090b] px-6">
      <form action={unlock} className="w-full max-w-sm space-y-4">
        <div className="space-y-1">
          <h1 className="text-lg font-semibold text-[#fafafa]">Interviewer passkey</h1>
          <p className="text-sm text-[#a1a1aa]">Starting and reviewing interviews needs the passkey.</p>
        </div>
        <input type="hidden" name="next" value={safeNext(next)} />
        <label htmlFor="passkey" className="sr-only">Passkey</label>
        <Input
          id="passkey"
          name="passkey"
          type="password"
          autoComplete="current-password"
          autoFocus
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? 'passkey-error' : undefined}
        />
        {error && (
          <p id="passkey-error" role="alert" className="text-sm text-[#f87171]">
            {error === 'locked'
              ? 'Too many attempts. Wait 15 minutes, then try again.'
              : 'That passkey didn\u2019t match. Try again.'}
          </p>
        )}
        <Button type="submit" className="w-full">Unlock</Button>
      </form>
    </main>
  );
}
