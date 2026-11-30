import { cookies } from 'next/headers';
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

async function unlock(formData: FormData) {
  'use server';
  const next = safeNext(formData.get('next'));
  const secret = process.env.ATRIUM_PASSKEY;
  const given = String(formData.get('passkey') ?? '').trim();
  if (!secret || given !== secret) {
    redirect(`/unlock?error=1&next=${encodeURIComponent(next)}`);
  }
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
            That passkey didn&apos;t match. Try again.
          </p>
        )}
        <Button type="submit" className="w-full">Unlock</Button>
      </form>
    </main>
  );
}
