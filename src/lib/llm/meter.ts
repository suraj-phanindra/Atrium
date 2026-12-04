import { randomBytes } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/server';
import { costOf, type Usage } from './pricing';

export type Lane = 'agent' | 'app' | 'grade';

// Kept on globalThis: route bundles and lib code must share one copy per server process.
const g = globalThis as unknown as {
  __atriumSpend?: Map<string, number>;
  __atriumGradeTokens?: Map<string, { sessionId: string; model: string; expires: number }>;
};
const spend = (g.__atriumSpend ??= new Map());
const gradeTokens = (g.__atriumGradeTokens ??= new Map());

// Spend so far on one lane of one session, loaded from the event log once and kept in memory.
// ponytail: calls in flight aren't counted, so parallel calls can overshoot the cap by a call or two.
export async function spentUsd(sessionId: string, lane: Lane): Promise<number> {
  const k = `${sessionId}:${lane}`;
  if (!spend.has(k)) {
    const { data } = await supabaseAdmin().from('events').select('metadata')
      .eq('session_id', sessionId).eq('event_type', 'llm_call').eq('metadata->>lane', lane).limit(10000);
    spend.set(k, (data ?? []).reduce((t, e: any) => t + (Number(e.metadata?.cost_usd) || 0), 0));
  }
  return spend.get(k)!;
}

// One row per model call: what was used, how hard, and what it cost. This is the session's
// "process budget" log (agent lane) and "product budget" log (app lane).
export async function recordCall(sessionId: string, lane: Lane, model: string, usage: Usage, extra: Record<string, unknown>) {
  const cost = costOf(model, usage);
  await spentUsd(sessionId, lane);
  spend.set(`${sessionId}:${lane}`, spend.get(`${sessionId}:${lane}`)! + cost);
  if (lane === 'grade') return; // the scorer's own calls aren't the candidate's spend
  const { error } = await supabaseAdmin().from('events').insert({
    session_id: sessionId,
    event_type: 'llm_call',
    raw_content: `${lane === 'agent' ? 'Coding agent' : "Candidate's app"}: ${model}${extra.effort ? ` (${extra.effort} effort)` : ''}, ` +
      `${usage.input_tokens ?? 0} in / ${usage.output_tokens ?? 0} out, $${cost.toFixed(4)}`,
    metadata: { lane, model, ...usage, cost_usd: cost, ...extra },
  });
  if (error) console.error('[llm] call log failed:', error.message);
}

export function newSessionToken() {
  return randomBytes(24).toString('base64url');
}

// The fresh grading sandbox runs the candidate's code, so it gets a token that only grades: one
// model, this session, a few minutes.
export function issueGradeToken(sessionId: string, model: string, ttlMs = 20 * 60_000) {
  const token = `g_${randomBytes(24).toString('base64url')}`;
  gradeTokens.set(token, { sessionId, model, expires: Date.now() + ttlMs });
  return token;
}

export function redeemGradeToken(token: string) {
  const t = gradeTokens.get(token);
  if (!t) return null;
  if (Date.now() > t.expires) { gradeTokens.delete(token); return null; }
  return t;
}
