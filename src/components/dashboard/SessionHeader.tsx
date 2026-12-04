'use client';

import { useEffect, useState } from 'react';
import { PulseDot } from './LiveIndicators';

interface SessionHeaderProps {
  title: string;
  candidateName: string;
  status: string;
  startedAt: string | null;
  endedAt?: string | null;
  onEndSession?: () => void;
  onExportReport?: () => void;
  exportDisabled?: boolean;
  curveball?: { title: string; at_minute: number; firedAt: string | null } | null;
  onThrowCurveball?: () => Promise<void>;
  spend?: { agent: { usd: number; budget: number } | null; app: { usd: number; budget: number } | null } | null;
}

export function SessionHeader({ title, candidateName, status, startedAt, endedAt, onEndSession, onExportReport, exportDisabled, curveball, onThrowCurveball, spend }: SessionHeaderProps) {
  const [elapsed, setElapsed] = useState(0);
  // Two clicks to throw: it changes the candidate's task and can't be taken back.
  const [cbState, setCbState] = useState<'idle' | 'confirm' | 'sending'>('idle');
  const [cbError, setCbError] = useState<string | null>(null);
  const clickCurveball = async () => {
    if (cbState === 'idle') { setCbState('confirm'); setCbError(null); return; }
    if (cbState !== 'confirm') return;
    setCbState('sending');
    try { await onThrowCurveball?.(); } catch (e: any) { setCbError(e.message); }
    setCbState('idle');
  };
  const curveballAt = curveball?.firedAt && startedAt
    ? Math.max(0, Math.floor((new Date(curveball.firedAt).getTime() - new Date(startedAt).getTime()) / 1000))
    : null;

  useEffect(() => {
    if (!startedAt) return;
    const start = new Date(startedAt).getTime();

    if (status === 'completed' && endedAt) {
      const end = new Date(endedAt).getTime();
      setElapsed(Math.floor((end - start) / 1000));
      return;
    }

    if (status === 'completed') return;

    const interval = setInterval(() => {
      setElapsed(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(interval);
  }, [startedAt, status, endedAt]);

  const formatDuration = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}m ${sec.toString().padStart(2, '0')}s`;
  };

  return (
    <div className="px-6 py-4 border-b border-[#1e1e22] animate-fade-in stagger-1">
      <div className="font-mono text-[12.5px] text-[#71717a] mb-1">
        Interview &rsaquo; {title}
      </div>
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-[26px] font-semibold text-[#fafafa] tracking-[-0.5px]">{title}</h1>
          <div className="flex items-center gap-4 mt-1 text-sm text-[#a1a1aa]">
            <span className="flex items-center gap-2">
              <PulseDot color={status === 'active' ? '#34d399' : '#71717a'} />
              {status === 'active' ? 'Live' : status === 'completed' ? 'Completed' : 'Pending'}
            </span>
            {candidateName && <span>Candidate: @{candidateName}</span>}
            <span className="font-mono">{formatDuration(elapsed)}</span>
            {curveball && curveballAt !== null && <span className="text-[#f59e0b]">Curveball thrown at {formatDuration(curveballAt)}</span>}
            {curveball && curveballAt === null && status !== 'completed' && <span className="text-[#71717a]">Curveball due at {curveball.at_minute}:00</span>}
            {spend?.agent && (
              <span className="font-mono text-[#71717a]" title="Estimated cost of the candidate's coding agent calls, against the session budget">
                Agent ${spend.agent.usd.toFixed(2)} / ${spend.agent.budget}
              </span>
            )}
            {spend?.app && (
              <span className="font-mono text-[#71717a]" title="Estimated cost of the model calls made by the candidate's own code">
                App ${spend.app.usd.toFixed(2)}
              </span>
            )}
          </div>
          {cbError && <div className="mt-1 text-xs text-[#f87171]">{cbError}</div>}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={onExportReport}
            disabled={exportDisabled}
            className="px-4 py-2 text-sm rounded-lg bg-[#18181b] border border-[#27272a] text-[#a1a1aa] hover:text-[#fafafa] transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:text-[#a1a1aa]"
          >
            Export Report
          </button>
          {curveball && status === 'active' && curveballAt === null && (
            <button
              onClick={clickCurveball}
              onBlur={() => cbState === 'confirm' && setCbState('idle')}
              disabled={cbState === 'sending'}
              title={curveball.title}
              className="px-4 py-2 text-sm rounded-lg border border-[#f59e0b]/40 bg-[#f59e0b]/10 text-[#f59e0b] hover:bg-[#f59e0b]/20 transition-colors disabled:opacity-50"
            >
              {cbState === 'confirm' ? 'Click again to throw it now' : cbState === 'sending' ? 'Throwing...' : 'Throw curveball'}
            </button>
          )}
          {status !== 'completed' && (
            <button
              onClick={onEndSession}
              className="px-4 py-2 text-sm rounded-lg bg-[#3b82f6] text-white hover:bg-[#3b82f6]/90 transition-colors"
            >
              End Session
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
