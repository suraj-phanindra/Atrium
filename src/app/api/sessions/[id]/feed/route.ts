import { supabaseAdmin } from '@/lib/supabase/server';
import { enforceDeadline } from '@/lib/session/finalize';
import { enforceCurveball } from '@/lib/session/curveball';
import { configOf } from '@/lib/challenge/config';
import { spentUsd } from '@/lib/llm/meter';

// Live dashboard data. Behind the interviewer passkey (proxy.ts), so insights and events never
// need to be readable with the public anon key. Incremental: the client passes the highest
// insight and event ids it already holds and gets only newer rows.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(req.url);
  const insightsAfter = Number(url.searchParams.get('insights_after')) || 0;
  const eventsAfter = Number(url.searchParams.get('events_after')) || 0;
  const supabase = supabaseAdmin();

  const [session, insights, events] = await Promise.all([
    supabase.from('sessions').select('status, started_at, ended_at, duration_minutes, curveball_at, challenges(config)').eq('id', id).maybeSingle(),
    supabase.from('insights').select('*').eq('session_id', id).gt('id', insightsAfter)
      .order('id', { ascending: true }),
    // First load: the latest 100 events. After that: everything newer than the cursor.
    // Model calls are summed into `spend` instead: one per agent step, they would bury the rest.
    eventsAfter
      ? supabase.from('events').select('*').eq('session_id', id).gt('id', eventsAfter).neq('event_type', 'llm_call')
          .order('id', { ascending: true }).limit(500)
      : supabase.from('events').select('*').eq('session_id', id).neq('event_type', 'llm_call')
          .order('id', { ascending: false }).limit(100),
  ]);

  if (!session.data) return Response.json({ error: 'Session not found' }, { status: 404 });
  // Past the time limit with no candidate polling (closed tab): end it from the dashboard too.
  // The next poll picks up the new status and events.
  await enforceDeadline({ id, ...session.data });
  const s: any = { id, ...session.data };
  await enforceCurveball(s);
  const cfg = configOf(s.challenges);
  const { challenges: _c, ...sessionOut } = s;
  return Response.json({
    session: {
      ...sessionOut,
      curveball: cfg.curveball ? { at_minute: cfg.curveball.at_minute, title: cfg.curveball.title } : null,
    },
    spend: cfg.models ? {
      agent: cfg.models.agent ? { usd: await spentUsd(id, 'agent'), budget: cfg.models.agent.budget_usd } : null,
      app: cfg.models.app ? { usd: await spentUsd(id, 'app'), budget: cfg.models.app.budget_usd } : null,
    } : null,
    insights: insights.data ?? [],
    events: eventsAfter ? (events.data ?? []) : (events.data ?? []).reverse(),
  });
}
