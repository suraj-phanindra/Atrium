'use client';

import { useState, useMemo, useEffect, useCallback } from 'react';
import { useSessionInsights } from '@/hooks/useSessionInsights';
import { TopNav } from './TopNav';
import { SessionHeader } from './SessionHeader';
import { StatsBar } from './StatsBar';
import { FilterBar } from './FilterBar';
import { Timeline } from './Timeline/Timeline';
import { InsightFeed } from './InsightFeed';
import { SessionSummary } from './SessionSummary';
import { Loader2 } from 'lucide-react';

interface DashboardPageProps {
  session: any;
}

export function DashboardPage({ session: initialSession }: DashboardPageProps) {
  const { insights, events, sessionPatch, reasoningUpdates, signals, copilotQuestions, phaseChanges, summary } = useSessionInsights(initialSession.id);
  // Status, started_at and ended_at come live from the feed poll.
  const session = useMemo(() => ({ ...initialSession, ...sessionPatch }), [initialSession, sessionPatch]);
  const [activeFilters, setActiveFilters] = useState(['ai', 'files', 'terminal', 'signals', 'reasoning', 'copilot']);
  const [generatingSummary, setGeneratingSummary] = useState(false);

  const challengeTitle = session.challenges?.title || 'Interview Session';
  const candidateName = session.candidate_name || 'Unknown';
  const isLive = session.status === 'active';
  const isCompleted = session.status === 'completed';

  // Completed but no summary yet (or a retry in flight): show the generating state until the feed
  // poll delivers one. If nothing arrives in 3 minutes (e.g. a restart lost it), offer a retry.
  const [retrying, setRetrying] = useState(false);
  const [stalled, setStalled] = useState(false);
  useEffect(() => { setRetrying(false); }, [summary?.id]);
  useEffect(() => {
    setGeneratingSummary(isCompleted && (!summary || retrying));
  }, [isCompleted, summary, retrying]);
  useEffect(() => {
    setStalled(false);
    if (!generatingSummary) return;
    const t = setTimeout(() => setStalled(true), 180_000);
    return () => clearTimeout(t);
  }, [generatingSummary]);
  const retryEvaluation = async () => {
    setRetrying(true);
    setStalled(false);
    const res = await fetch(`/api/sessions/${session.id}/summary`, { method: 'POST' }).catch(() => null);
    if (!res?.ok) setRetrying(false);
  };

  const throwCurveball = async () => {
    const res = await fetch(`/api/sessions/${session.id}/curveball`, { method: 'POST' }).catch(() => null);
    if (!res?.ok) {
      const body = await res?.json().catch(() => null);
      throw new Error(body?.error || 'Throwing the curveball failed. Try again.');
    }
  };

  const toggleFilter = (filter: string) => {
    setActiveFilters(prev =>
      prev.includes(filter)
        ? prev.filter(f => f !== filter)
        : [...prev, filter]
    );
  };

  const stats = useMemo(() => ({
    aiPrompts: events.filter(e => e.event_type === 'claude_code_event').length,
    filesChanged: events.filter(e => e.event_type === 'file_change').length,
    commandsRun: events.filter(e => e.event_type === 'terminal_output').length,
    signals: {
      green: signals.filter(s => s.content?.signal_type === 'green').length,
      yellow: signals.filter(s => s.content?.signal_type === 'yellow').length,
      red: signals.filter(s => s.content?.signal_type === 'red').length,
    },
    reasoningCount: reasoningUpdates.length,
    copilotTips: copilotQuestions.length,
    phaseChanges: phaseChanges.length,
    highPriorityCopilot: copilotQuestions.filter(q => q.content?.priority === 'high').length,
    codeRuns: events.filter(e => e.event_type === 'code_run').length,
  }), [events, signals, reasoningUpdates, copilotQuestions, phaseChanges]);

  const [elapsed, setElapsed] = useState('0m 00s');

  useEffect(() => {
    if (!session.started_at) return;
    const start = new Date(session.started_at).getTime();

    if (isCompleted && session.ended_at) {
      const end = new Date(session.ended_at).getTime();
      const s = Math.floor((end - start) / 1000);
      setElapsed(`${Math.floor(s / 60)}m ${(s % 60).toString().padStart(2, '0')}s`);
      return;
    }

    const tick = () => {
      const s = Math.floor((Date.now() - start) / 1000);
      setElapsed(`${Math.floor(s / 60)}m ${(s % 60).toString().padStart(2, '0')}s`);
    };
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [session.started_at, isCompleted, session.ended_at]);

  const handleEndSession = async () => {
    await fetch(`/api/sessions/${session.id}/end`, { method: 'POST' });
  };

  const handleExportReport = useCallback(async () => {
    if (!summary) return;
    const { exportSessionPdf } = await import('@/lib/exportPdf');
    exportSessionPdf({
      challengeTitle,
      candidateName,
      duration: elapsed,
      sessionDate: session.started_at
        ? new Date(session.started_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
        : new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
      summary: summary.content,
      signalCounts: stats.signals,
    });
  }, [summary, challengeTitle, candidateName, elapsed, session.started_at, stats.signals]);

  return (
    <div className="min-h-screen bg-[#09090b]">
      {/* Background glow */}
      <div className="fixed top-0 left-1/2 -translate-x-1/2 w-[600px] h-[400px] bg-[#3b82f6]/[0.04] rounded-full blur-[120px] pointer-events-none" />

      <div className="relative z-10">
        <TopNav />
        <SessionHeader
          title={challengeTitle}
          candidateName={candidateName}
          status={session.status}
          startedAt={session.started_at}
          endedAt={session.ended_at}
          onEndSession={handleEndSession}
          onExportReport={handleExportReport}
          exportDisabled={!summary || !!summary.content?.status}
          curveball={session.curveball ? { ...session.curveball, firedAt: session.curveball_at ?? null } : null}
          onThrowCurveball={throwCurveball}
          spend={session.spend ?? null}
        />
        <StatsBar {...stats} />
        <FilterBar
          activeFilters={activeFilters}
          onToggleFilter={toggleFilter}
          duration={elapsed}
        />

        {/* The summary sits above the evidence; the timeline and feed stay visible so the
            interviewer can check the model's verdict against what actually happened. */}
        {summary && !retrying && <SessionSummary summary={summary} onRetry={retryEvaluation} />}
        {generatingSummary && (
          <div className="mx-6 mb-4 rounded-xl border border-[#3b82f6]/30 bg-[#3b82f6]/[0.06] p-4 flex items-center gap-3 animate-fade-in">
            <Loader2 className="w-5 h-5 text-[#3b82f6] animate-spin" />
            <div>
              <span className="text-sm font-medium text-[#fafafa]">Generating interview report...</span>
              <span className="text-xs text-[#71717a] ml-2">Opus 5.5 is analyzing the session</span>
            </div>
            {stalled && (
              <button onClick={retryEvaluation} className="ml-auto text-xs text-[#3b82f6] hover:underline">
                Taking too long? Retry
              </button>
            )}
          </div>
        )}
        <Timeline
          events={events}
          insights={insights}
          sessionStartTime={session.started_at}
          isLive={isLive}
          activeFilters={activeFilters}
        />
        <InsightFeed
          insights={insights}
          events={events}
          sessionStartTime={session.started_at}
        />
      </div>
    </div>
  );
}
