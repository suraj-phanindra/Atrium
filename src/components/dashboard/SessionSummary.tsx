'use client';

interface SessionSummaryProps {
  summary: any;
  onRetry?: () => void;
}

const HIRING_SIGNAL_COLORS: Record<string, { bg: string; text: string }> = {
  strong_yes: { bg: '#34d39920', text: '#34d399' },
  yes: { bg: '#34d39915', text: '#34d399' },
  lean_yes: { bg: '#34d39910', text: '#34d399' },
  lean_no: { bg: '#fb923c10', text: '#fb923c' },
  no: { bg: '#f8717110', text: '#f87171' },
  strong_no: { bg: '#f8717120', text: '#f87171' },
};

const FINAL_TESTS: Record<string, { label: string; color: string }> = {
  passed: { label: 'Passed', color: 'text-[#34d399]' },
  failed: { label: 'Failed', color: 'text-[#f87171]' },
  timeout: { label: 'Timed out', color: 'text-[#fb923c]' },
  not_run: { label: 'Not run', color: 'text-[#a1a1aa]' },
};

export function SessionSummary({ summary, onRetry }: SessionSummaryProps) {
  const content = summary?.content;
  if (!content) return null;

  // No score to show: say plainly what happened rather than rendering 0.0/10.
  if (content.status === 'no_show' || content.status === 'failed') {
    return (
      <div className="mx-6 rounded-xl border border-[#27272a] bg-[#111114] p-6 animate-fade-in">
        <h2 className="text-lg font-semibold text-[#fafafa] mb-2">
          {content.status === 'no_show' ? 'Interview not started' : 'Evaluation failed'}
        </h2>
        <p className="text-sm text-[#a1a1aa]">{content.one_line_summary}</p>
        {content.status === 'failed' && (
          <>
            <p className="text-xs text-[#71717a] mt-2">The activity timeline below is still accurate; review it directly.</p>
            {onRetry && (
              <button
                onClick={onRetry}
                className="mt-3 px-3 py-1.5 text-xs rounded-md bg-[#3b82f6]/10 border border-[#3b82f6]/30 text-[#3b82f6] hover:bg-[#3b82f6]/20"
              >
                Retry evaluation
              </button>
            )}
          </>
        )}
      </div>
    );
  }

  const hiringColors = HIRING_SIGNAL_COLORS[content.hiring_signal] || { bg: '#18181b', text: '#a1a1aa' };

  return (
    <div className="mx-6 rounded-xl border border-[#27272a] bg-[#111114] p-6 animate-fade-in">
      <h2 className="text-lg font-semibold text-[#fafafa] mb-4">Session Complete: Summary</h2>

      {/* Score + Hiring Signal */}
      <div className="flex items-center gap-8 mb-6">
        <div>
          <span className="text-[11px] uppercase tracking-wide text-[#71717a]">Overall Score</span>
          {typeof content.overall_score === 'number' ? (
            <>
              <div className="text-3xl font-bold text-[#fafafa] font-mono">{Math.min(10, content.overall_score).toFixed(1)}<span className="text-lg text-[#71717a]">/10</span></div>
              {typeof content.scored_weight_pct === 'number' && content.scored_weight_pct < 100 && (
                <div className={`text-[10px] ${content.scored_weight_pct < 50 ? 'text-[#fb923c]' : 'text-[#71717a]'}`}>
                  Based on {content.scored_weight_pct}% of the rubric; the rest had too little evidence
                </div>
              )}
            </>
          ) : (
            <div className="mt-1 text-sm text-[#a1a1aa]">Not enough evidence to score</div>
          )}
        </div>
        <div>
          <span className="text-[11px] uppercase tracking-wide text-[#71717a]">Hiring Signal</span>
          <div
            className="mt-1 px-3 py-1 rounded-lg text-sm font-medium uppercase tracking-wide"
            style={{ backgroundColor: hiringColors.bg, color: hiringColors.text }}
          >
            {content.hiring_signal?.replace(/_/g, ' ')}
          </div>
        </div>
        {content.challenge_score && (
          <div>
            <span className="text-[11px] uppercase tracking-wide text-[#71717a]">Auto Score</span>
            <div className="text-3xl font-bold text-[#fafafa] font-mono">
              {content.challenge_score.points}<span className="text-lg text-[#71717a]">/{content.challenge_score.max}</span>
            </div>
            {content.challenge_score.parts?.map((part: any) => (
              <div key={part.name} className="text-[10px] text-[#a1a1aa]" title={part.detail}>
                {part.name}: {part.points}/{part.max}
              </div>
            ))}
            {content.challenge_score.not_scored && <div className="text-[10px] text-[#71717a] max-w-[260px]">{content.challenge_score.not_scored}</div>}
          </div>
        )}
        {content.final_tests && content.final_tests !== 'scored' && (
          <div>
            <span className="text-[11px] uppercase tracking-wide text-[#71717a]">Final Tests</span>
            <div className={`mt-1 text-sm font-medium ${FINAL_TESTS[content.final_tests]?.color ?? 'text-[#a1a1aa]'}`}>
              {FINAL_TESTS[content.final_tests]?.label ?? content.final_tests}
            </div>
            {/* Pristine tests and environment; the candidate's final code is stored for review. */}
            <div className="text-[10px] text-[#71717a]">Graded in a fresh sandbox</div>
          </div>
        )}
      </div>
      {/* Code that can interfere with the test runner: check the final code before trusting a pass. */}
      {content.review_flags?.length > 0 && (
        <div role="alert" className="mb-6 rounded-lg border border-[#fb923c]/30 bg-[#fb923c]/[0.06] px-4 py-3 text-xs text-[#fb923c]">
          Review the final code before trusting the test result. Patterns that can interfere with the test runner appear in: {content.review_flags.join('; ')}
        </div>
      )}

      {(content.curveball || content.spend) && (
        <div className="mb-4 flex gap-6 text-xs text-[#a1a1aa]">
          {content.curveball && (
            <span>
              <span className="text-[#f59e0b]">Curveball</span> at {Math.floor(content.curveball.at_seconds / 60)}:{String(content.curveball.at_seconds % 60).padStart(2, '0')}
              {content.curveball.by === 'interviewer' ? ' (thrown by the interviewer)' : ' (automatic)'}
            </span>
          )}
          {content.spend && (
            <span title="Estimated cost of metered model calls">
              Model spend:
              {content.spend.agent !== undefined && ` coding agent $${content.spend.agent.toFixed(2)}`}
              {content.spend.agent !== undefined && content.spend.app !== undefined && ','}
              {content.spend.app !== undefined && ` candidate's app $${content.spend.app.toFixed(2)}`}
            </span>
          )}
        </div>
      )}

      {/* One-line summary */}
      {content.one_line_summary && (
        <p className="text-sm text-[#a1a1aa] mb-6 italic">&ldquo;{content.one_line_summary}&rdquo;</p>
      )}

      {/* Rubric Scores */}
      {content.rubric_scores?.length > 0 && (
        <div className="mb-6">
          <h3 className="text-xs uppercase tracking-wide text-[#71717a] mb-3">Rubric Scores</h3>
          <div className="space-y-2">
            {content.rubric_scores.map((score: any, i: number) => (
              <div key={i} className="flex items-center gap-3">
                <span className="text-xs text-[#a1a1aa] w-[180px] truncate">{score.criterion}</span>
                <span className="text-[10px] text-[#71717a] font-mono w-[40px]">{score.weight}%</span>
                {typeof score.score === 'number' ? (
                  <>
                    <div className="flex-1 h-2 bg-[#18181b] rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-500"
                        style={{
                          width: `${Math.min(100, score.score * 10)}%`,
                          backgroundColor: score.score >= 7 ? '#34d399' : score.score >= 5 ? '#fb923c' : '#f87171',
                        }}
                      />
                    </div>
                    <span className="text-sm font-mono text-[#fafafa] w-[30px] text-right">{Math.min(10, score.score).toFixed(1)}</span>
                  </>
                ) : (
                  // Left out of the overall score.
                  <span className="flex-1 text-xs text-[#71717a]" title={score.notes}>Not enough evidence</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Strengths + Concerns + Follow-ups */}
      <div className="grid grid-cols-3 gap-4">
        <div className="rounded-lg bg-[#09090b] border border-[#1e1e22] p-4">
          <h4 className="text-xs uppercase tracking-wide text-[#34d399] mb-2">Strengths</h4>
          <ul className="space-y-1">
            {content.strengths?.map((s: string, i: number) => (
              <li key={i} className="text-xs text-[#a1a1aa]">{s}</li>
            ))}
          </ul>
        </div>
        <div className="rounded-lg bg-[#09090b] border border-[#1e1e22] p-4">
          <h4 className="text-xs uppercase tracking-wide text-[#f87171] mb-2">Concerns</h4>
          <ul className="space-y-1">
            {content.concerns?.map((c: string, i: number) => (
              <li key={i} className="text-xs text-[#a1a1aa]">{c}</li>
            ))}
          </ul>
        </div>
        <div className="rounded-lg bg-[#09090b] border border-[#1e1e22] p-4">
          <h4 className="text-xs uppercase tracking-wide text-[#3b82f6] mb-2">Follow-ups</h4>
          <ul className="space-y-1">
            {content.recommended_follow_ups?.map((f: string, i: number) => (
              <li key={i} className="text-xs text-[#a1a1aa]">{i + 1}. {f}</li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
