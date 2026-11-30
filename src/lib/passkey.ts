// Interviewer passkey. The passphrase lives only in the ATRIUM_PASSKEY env var (a Fly secret).
// The unlock cookie holds a hash of it, so changing the secret signs everyone out.
export const PASSKEY_COOKIE = 'atrium_passkey';

export async function passkeyToken(passkey: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`atrium:${passkey}`));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
