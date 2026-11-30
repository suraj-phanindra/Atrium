import { finalizeSession } from '@/lib/session/finalize';

// Interviewer End (passkey-gated in proxy.ts). Also ends a session that never started (no-show).
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const result = await finalizeSession(id, 'interviewer');
    if (!result.claimed) {
      return Response.json({ error: 'This interview has already ended' }, { status: 409 });
    }
    return Response.json({ status: 'completed', testStatus: result.testStatus });
  } catch (error) {
    console.error('[end] failed:', error);
    return Response.json({ error: 'Ending the interview failed. Try again.' }, { status: 500 });
  }
}
