import { supabaseAdmin } from '@/lib/supabase/server';
import { isPastDeadline } from '@/lib/session/duration';
import { configOf } from '@/lib/challenge/config';
import { AGENT_MODELS } from '@/lib/llm/pricing';
import { recordCall, redeemGradeToken, spentUsd, type Lane } from '@/lib/llm/meter';

// Anthropic-compatible proxy for model calls made from inside a sandbox. The sandbox holds only a
// per-session token; this route holds the real key, enforces the challenge's model choices and
// budget, and logs every call (model, effort, tokens, estimated cost).
//   agent: Claude Code in the candidate's terminal (ANTHROPIC_BASE_URL=.../api/llm/agent)
//   app:   the model the candidate's own code calls (MODEL_BASE_URL=.../api/llm/app)
//   grade: the challenge's scorer in the fresh grading sandbox (one-time token)

const UPSTREAM = 'https://api.anthropic.com';

function error(status: number, type: string, message: string) {
  return Response.json({ type: 'error', error: { type, message } }, { status });
}

async function authorize(lane: Lane, token: string) {
  if (lane === 'grade') {
    const t = redeemGradeToken(token);
    return t ? { sessionId: t.sessionId, model: t.model as string | null, budget: Infinity } : null;
  }
  const { data: s } = await supabaseAdmin().from('sessions')
    .select('id, status, started_at, duration_minutes, challenges(config)').eq('llm_token', token).maybeSingle();
  if (!s || s.status !== 'active' || isPastDeadline(s)) return null;
  const models = configOf((s as any).challenges).models;
  if (lane === 'agent' && models?.agent) return { sessionId: s.id, model: null, budget: models.agent.budget_usd };
  if (lane === 'app' && models?.app) return { sessionId: s.id, model: models.app.model, budget: models.app.budget_usd };
  return null;
}

export async function POST(req: Request, { params }: { params: Promise<{ lane: string; path: string[] }> }) {
  const { lane, path } = await params;
  const endpoint = path.join('/');
  if (!['agent', 'app', 'grade'].includes(lane)) return error(404, 'not_found_error', 'Unknown route');
  if (endpoint !== 'v1/messages' && endpoint !== 'v1/messages/count_tokens') {
    return error(404, 'not_found_error', `Only /v1/messages is available here, not /${endpoint}`);
  }
  const token = req.headers.get('x-api-key') || req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
  const auth = token ? await authorize(lane as Lane, token) : null;
  if (!auth) return error(401, 'authentication_error', 'This interview has ended or the token is not valid.');

  let body: any;
  try { body = await req.json(); } catch { return error(400, 'invalid_request_error', 'Body must be JSON'); }
  if (auth.model) {
    body.model = auth.model; // the candidate's app and the scorer use the challenge's model, always
    // Kettleby's model client always sends temperature 0, which the 5.5 models reject ("deprecated
    // for this model"). It can't be edited (the scorer restores it), so drop it here.
    delete body.temperature;
  } else if (!AGENT_MODELS.includes(body.model)) {
    return error(400, 'invalid_request_error', `Model ${body.model} isn't offered in this interview. Use one of: ${AGENT_MODELS.join(', ')}.`);
  }
  if (body.speed && body.speed !== 'standard') return error(400, 'invalid_request_error', 'Fast mode is not offered in this interview.');

  const counting = endpoint.endsWith('count_tokens');
  if (!counting) {
    const spent = await spentUsd(auth.sessionId, lane as Lane);
    if (spent >= auth.budget) {
      return error(403, 'permission_error', `This interview's model budget ($${auth.budget}) is used up.`);
    }
  }

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'anthropic-version': req.headers.get('anthropic-version') || '2023-06-01',
    'x-api-key': process.env.CANDIDATE_ANTHROPIC_KEY || process.env.ANTHROPIC_API_KEY || '',
  };
  const beta = req.headers.get('anthropic-beta');
  if (beta) headers['anthropic-beta'] = beta;
  const upstream = await fetch(`${UPSTREAM}/${endpoint}`, { method: 'POST', headers, body: JSON.stringify(body) });
  if (counting || !upstream.ok || !upstream.body) {
    return new Response(upstream.body, { status: upstream.status, headers: { 'content-type': upstream.headers.get('content-type') || 'application/json' } });
  }

  const extra = {
    effort: body.output_config?.effort ?? null,
    thinking: body.thinking?.type ?? null,
    stream: !!body.stream,
  };
  const log = (usage: Record<string, number>) =>
    recordCall(auth.sessionId, lane as Lane, body.model, usage, extra).catch(e => console.error('[llm] log failed:', e));

  if (!body.stream) {
    const json = await upstream.json();
    await log(json.usage ?? {});
    return Response.json(json, { status: upstream.status });
  }
  // Stream straight through; read the usage from a copy (message_start has the input side,
  // message_delta the running output count).
  const [toClient, toMeter] = upstream.body.tee();
  void (async () => {
    const usage: Record<string, number> = {};
    const reader = toMeter.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += value;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        try {
          const ev = JSON.parse(line.slice(5));
          if (ev.type === 'message_start') Object.assign(usage, ev.message?.usage);
          if (ev.type === 'message_delta' && ev.usage) Object.assign(usage, ev.usage);
        } catch { /* keep-alives and partial lines */ }
      }
    }
    await log(usage);
  })().catch(e => console.error('[llm] stream meter failed:', e));
  return new Response(toClient, {
    status: upstream.status,
    headers: { 'content-type': upstream.headers.get('content-type') || 'text/event-stream', 'cache-control': 'no-cache' },
  });
}
