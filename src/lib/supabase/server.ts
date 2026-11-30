import { createClient } from '@supabase/supabase-js';

export function supabaseAdmin() {
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  );
}

// Candidate-side routes have no passkey, so their spend is gated on a real interview in the right state.
// An unknown or malformed id reads as null and fails the check.
export async function sessionHasStatus(sessionId: unknown, status: 'pending' | 'active') {
  if (typeof sessionId !== 'string') return false;
  const { data } = await supabaseAdmin().from('sessions').select('status').eq('id', sessionId).maybeSingle();
  return data?.status === status;
}
