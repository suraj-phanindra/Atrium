import Anthropic from '@anthropic-ai/sdk';
import { supabaseAdmin } from '@/lib/supabase/server';
import { OBSERVER_SYSTEM_PROMPT, OBSERVER_USER_MESSAGE } from './prompts';

const anthropic = new Anthropic();

interface ObserverContext {
  sessionId: string;
  challengeDescription: string;
  expectedBugs: any[];
  solutionHints: string;
  rubricCriteria: any[];
  lastProcessedEventId: number;
  previousInsights: any[];
  sessionStartTime: Date;
  failedAt?: number; // cursor of a batch whose output didn't parse, retried once
}

// The observer may only write live insights. 'summary' is written by finalizeSession alone, so
// candidate text steering the model can't plant a fake final evaluation.
const OBSERVER_INSIGHT_TYPES = new Set(['reasoning_update', 'signal', 'copilot_question', 'phase_change']);

export async function runObserverCycle(ctx: ObserverContext) {
  const supabase = supabaseAdmin();

  // 1. Fetch new events since last processed
  const { data: newEvents } = await supabase
    .from('events')
    .select('*')
    .eq('session_id', ctx.sessionId)
    .gt('id', ctx.lastProcessedEventId)
    .neq('event_type', 'llm_call') // per-call spend rows; the terminal already shows the agent at work
    .order('id', { ascending: true })
    .limit(50);

  if (!newEvents?.length) {
    return { insights: [], lastProcessedEventId: ctx.lastProcessedEventId };
  }

  // 2. Call Opus 5.5 for analysis
  const elapsed = Math.floor((Date.now() - ctx.sessionStartTime.getTime()) / 1000);

  let responseText = '';
  const stream = anthropic.messages.stream({
    model: 'claude-opus-5-5',
    max_tokens: 16000,
    output_config: { effort: 'low' },
    system: OBSERVER_SYSTEM_PROMPT(
      ctx.challengeDescription,
      ctx.expectedBugs,
      ctx.solutionHints,
      ctx.rubricCriteria
    ),
    messages: [{ role: 'user', content: OBSERVER_USER_MESSAGE(newEvents, ctx.previousInsights, elapsed) }],
  });

  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      responseText += event.delta.text;
    }
  }

  // 3. Parse and insert insights
  let insights: any[] = [];
  try {
    const cleaned = responseText.replace(/```json\n?|\n?```/g, '').trim();
    const parsed = JSON.parse(cleaned);
    insights = (Array.isArray(parsed) ? parsed : []).filter(
      (i: any) => OBSERVER_INSIGHT_TYPES.has(i?.insight_type) && i.content && typeof i.content === 'object'
    );
    ctx.failedAt = undefined;
  } catch {
    // Retry this batch once on the next tick; if it fails again, move past it.
    if (ctx.failedAt !== ctx.lastProcessedEventId) {
      ctx.failedAt = ctx.lastProcessedEventId;
      return { insights: [], lastProcessedEventId: ctx.lastProcessedEventId };
    }
    ctx.failedAt = undefined;
    return { insights: [], lastProcessedEventId: newEvents[newEvents.length - 1].id };
  }

  // Content dedup: skip signals with same criterion+type as recent signals
  if (insights.length) {
    const recentSignals = ctx.previousInsights
      .filter((i: any) => i.insight_type === 'signal')
      .slice(-5);

    insights = insights.filter((i: any) => {
      if (i.insight_type !== 'signal') return true;
      return !recentSignals.some((s: any) =>
        s.content?.rubric_criterion === i.content?.rubric_criterion &&
        s.content?.signal_type === i.content?.signal_type
      );
    });
  }

  if (insights.length) {
    await supabase.from('insights').insert(
      insights.map((i: any) => ({
        session_id: ctx.sessionId,
        insight_type: i.insight_type,
        content: i.content,
        rubric_criterion: i.content?.rubric_criterion || null,
      }))
    );
  }

  return { insights, lastProcessedEventId: newEvents[newEvents.length - 1].id };
}

// Active observer loops stored by sessionId. One loop per session: start is idempotent, so page
// reloads and sandbox reconnects can call it freely.
const activeLoops = new Map<string, ReturnType<typeof setInterval>>();
const starting = new Set<string>();

export async function startObserverLoop(sessionId: string) {
  if (activeLoops.has(sessionId) || starting.has(sessionId)) return;
  starting.add(sessionId);
  try {
    const supabase = supabaseAdmin();

    const { data: session } = await supabase
      .from('sessions')
      .select('*, challenges(*), rubrics(*)')
      .eq('id', sessionId)
      .single();

    if (!session?.challenges || !session?.rubrics) {
      throw new Error('Missing challenge or rubric for session');
    }
    if (session.status !== 'active') return;

    // Resume rather than replay: after a restart, pick up after the events that existing insights
    // already cover, with those insights as context.
    const { data: recent } = await supabase
      .from('insights').select('*').eq('session_id', sessionId)
      .order('id', { ascending: false }).limit(10);
    const previousInsights = (recent || []).reverse();
    let lastProcessedEventId = 0;
    const latest = previousInsights[previousInsights.length - 1];
    if (latest?.timestamp) {
      const { data: covered } = await supabase
        .from('events').select('id').eq('session_id', sessionId)
        .lte('timestamp', latest.timestamp).order('id', { ascending: false }).limit(1);
      lastProcessedEventId = covered?.[0]?.id ?? 0;
    }

    const ctx: ObserverContext = {
      sessionId,
      challengeDescription: (session as any).challenges.description,
      expectedBugs: (session as any).challenges.expected_bugs || [],
      solutionHints: (session as any).challenges.solution_hints || '',
      rubricCriteria: (session as any).rubrics.criteria || [],
      lastProcessedEventId,
      previousInsights,
      sessionStartTime: new Date(session.started_at || session.created_at),
    };

    let busy = false;
    const interval = setInterval(async () => {
      if (busy) return; // a slow model call must not overlap the next tick
      busy = true;
      try {
        // Stop on our own once the interview is over, even if the ending request ran elsewhere.
        const { data: s } = await supabase.from('sessions').select('status').eq('id', sessionId).maybeSingle();
        if (s?.status !== 'active') {
          stopObserverLoop(sessionId);
          return;
        }
        const result = await runObserverCycle(ctx);
        ctx.lastProcessedEventId = result.lastProcessedEventId;
        ctx.previousInsights.push(...result.insights);
        // Keep only last 10 insights for context window
        if (ctx.previousInsights.length > 10) {
          ctx.previousInsights = ctx.previousInsights.slice(-10);
        }
      } catch (e) {
        console.error('Observer cycle error:', e);
      } finally {
        busy = false;
      }
    }, 10000);

    activeLoops.set(sessionId, interval);
  } finally {
    starting.delete(sessionId);
  }
}

export function stopObserverLoop(sessionId: string) {
  const interval = activeLoops.get(sessionId);
  if (interval) {
    clearInterval(interval);
    activeLoops.delete(sessionId);
  }
}
