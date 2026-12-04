import { fireCurveball } from '@/lib/session/curveball';

// Interviewer "Throw curveball" (passkey-gated in proxy.ts). It also fires on its own at the
// challenge's minute; whichever comes first wins, once.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const result = await fireCurveball(id, 'interviewer');
    return result.fired ? Response.json(result) : Response.json({ error: result.reason }, { status: 409 });
  } catch (e) {
    console.error('[curveball] failed:', e);
    return Response.json({ error: 'Throwing the curveball failed. Try again.' }, { status: 500 });
  }
}
