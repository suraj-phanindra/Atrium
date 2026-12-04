'use client';

import { useEffect, useState, useCallback, useRef } from 'react';

const POLL_MS = 2000;

// Polls the passkey-gated feed route instead of reading Supabase tables with the public anon key.
export function useSessionInsights(sessionId: string) {
  const [insights, setInsights] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [sessionPatch, setSessionPatch] = useState<Record<string, any>>({});
  const cursor = useRef({ insights: 0, events: 0 });
  const inFlight = useRef(false);

  const refetchInsights = useCallback(async () => {
    if (inFlight.current) return; // an overlapping poll would append the same rows twice
    inFlight.current = true;
    try {
      const { insights: i, events: e } = cursor.current;
      const res = await fetch(`/api/sessions/${sessionId}/feed?insights_after=${i}&events_after=${e}`);
      if (!res.ok) return;
      const data = await res.json();
      setSessionPatch({ ...data.session, spend: data.spend ?? null });
      if (data.insights.length) {
        cursor.current.insights = data.insights[data.insights.length - 1].id;
        setInsights(prev => [...prev, ...data.insights]);
      }
      if (data.events.length) {
        cursor.current.events = data.events[data.events.length - 1].id;
        setEvents(prev => [...prev, ...data.events].slice(-200));
      }
    } catch {
      // Network blip: the next poll picks up from the same cursor.
    } finally {
      inFlight.current = false;
    }
  }, [sessionId]);

  useEffect(() => {
    cursor.current = { insights: 0, events: 0 };
    setInsights([]);
    setEvents([]);
    refetchInsights();
    const timer = setInterval(refetchInsights, POLL_MS);
    return () => clearInterval(timer);
  }, [refetchInsights]);

  return {
    insights,
    events,
    sessionPatch,
    refetchInsights,
    reasoningUpdates: insights.filter(i => i.insight_type === 'reasoning_update'),
    signals: insights.filter(i => i.insight_type === 'signal'),
    copilotQuestions: insights.filter(i => i.insight_type === 'copilot_question'),
    phaseChanges: insights.filter(i => i.insight_type === 'phase_change'),
    // The latest summary wins, so a retried evaluation replaces a failed one.
    summary: insights.filter(i => i.insight_type === 'summary').at(-1),
  };
}
