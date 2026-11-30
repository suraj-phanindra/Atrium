import { after } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { writeSummary } from '@/lib/session/finalize';

// Interviewer retry for an evaluation that failed or was lost (e.g. a restart mid-generation).
// Passkey-gated in proxy.ts. The new summary arrives on the dashboard's feed poll.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { data: session } = await supabaseAdmin()
    .from('sessions')
    .select('*, challenges(*), rubrics(*)')
    .eq('id', id)
    .maybeSingle();
  if (!session || session.status !== 'completed' || !session.started_at) {
    return Response.json({ error: 'Only a completed interview can be re-evaluated' }, { status: 409 });
  }
  after(() => writeSummary(id, session, (session as any).challenges, (session as any).rubrics));
  return Response.json({ status: 'generating' }, { status: 202 });
}
