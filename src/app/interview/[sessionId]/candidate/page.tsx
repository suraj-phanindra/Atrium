'use client';

import { useEffect, useState, useCallback, useRef } from 'react';
import Image from 'next/image';
import { useParams } from 'next/navigation';
import { Clock, Loader2, Square, TerminalSquare, FileText, Play, Save, Send, CheckCircle, ShieldX } from 'lucide-react';
import { Allotment } from 'allotment';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import FileExplorer from '@/components/ide/FileExplorer';
import TabBar from '@/components/ide/TabBar';
import EditorArea from '@/components/ide/EditorArea';
import TerminalPanel from '@/components/ide/TerminalPanel';
import OutputPanel, { type OutputPanelRef } from '@/components/ide/OutputPanel';
import StatusBar from '@/components/ide/StatusBar';
import ClaudeChat from '@/components/ide/ClaudeChat';

export default function CandidatePage() {
  const params = useParams();
  const sessionId = params.sessionId as string;

  // Session state
  const [session, setSession] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [sandboxReady, setSandboxReady] = useState(false);
  const [sessionEnded, setSessionEnded] = useState(false);

  // File explorer
  const [fileList, setFileList] = useState<string[]>([]);
  const [fileListLoading, setFileListLoading] = useState(false);

  // Multi-tab editor state
  const [openTabs, setOpenTabs] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState<string | null>(null);
  const [tabContents, setTabContents] = useState<Record<string, string>>({});
  const [tabEdited, setTabEdited] = useState<Record<string, string>>({});
  const [tabDirty, setTabDirty] = useState<Record<string, boolean>>({});
  const [fileLoading, setFileLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // Bottom panel: output (default) or terminal
  const [terminalVisible, setTerminalVisible] = useState(false);
  // Once opened, the terminal stays mounted (hidden when not shown) so toggling doesn't reconnect it.
  const [terminalOpened, setTerminalOpened] = useState(false);
  const [outputVisible, setOutputVisible] = useState(true);
  const outputRef = useRef<OutputPanelRef>(null);
  const [submitting, setSubmitting] = useState(false);
  // Save/submit failures shown in the status bar; previously they failed silently.
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  // A mid-session change of requirements, once the team sends it.
  const [curveball, setCurveball] = useState<{ at: string; title: string; message: string } | null>(null);

  // -- File operations --

  const fetchFileList = useCallback(async () => {
    if (!sandboxReady) return;
    setFileListLoading(true);
    try {
      const res = await fetch(`/api/sandbox/files?session_id=${sessionId}`);
      if (res.ok) {
        const data = await res.json();
        setFileList(data.files || []);
      }
    } catch (err) {
      console.error('Failed to fetch file list:', err);
    } finally {
      setFileListLoading(false);
    }
  }, [sessionId, sandboxReady]);

  const fetchFileContent = useCallback(async (path: string) => {
    setFileLoading(true);
    try {
      const res = await fetch(`/api/sandbox/files?session_id=${sessionId}&path=${encodeURIComponent(path)}`);
      if (res.ok) {
        const data = await res.json();
        setTabContents((prev) => ({ ...prev, [path]: data.content }));
        setTabEdited((prev) => ({ ...prev, [path]: data.content }));
        setTabDirty((prev) => ({ ...prev, [path]: false }));
      }
    } catch (err) {
      console.error('Failed to fetch file:', err);
    } finally {
      setFileLoading(false);
    }
  }, [sessionId]);

  const openFile = useCallback((path: string) => {
    setOpenTabs((prev) => (prev.includes(path) ? prev : [...prev, path]));
    setActiveTab(path);
    if (!(path in tabContents) && path !== '__CHALLENGE.md') {
      fetchFileContent(path);
    }
  }, [tabContents, fetchFileContent]);

  const closeTab = useCallback((path: string) => {
    if (tabDirty[path]) {
      if (!window.confirm('Unsaved changes will be lost. Close anyway?')) return;
    }
    setOpenTabs((prev) => {
      const next = prev.filter((p) => p !== path);
      if (activeTab === path) {
        const idx = prev.indexOf(path);
        const newActive = next[Math.min(idx, next.length - 1)] || null;
        setActiveTab(newActive);
      }
      return next;
    });
    setTabContents((prev) => { const n = { ...prev }; delete n[path]; return n; });
    setTabEdited((prev) => { const n = { ...prev }; delete n[path]; return n; });
    setTabDirty((prev) => { const n = { ...prev }; delete n[path]; return n; });
  }, [activeTab, tabDirty]);

  const handleEditorChange = useCallback((value: string) => {
    if (!activeTab) return;
    setTabEdited((prev) => ({ ...prev, [activeTab]: value }));
    setTabDirty((prev) => ({ ...prev, [activeTab]: value !== tabContents[activeTab] }));
  }, [activeTab, tabContents]);

  const saveFile = useCallback(async () => {
    if (!activeTab || !tabDirty[activeTab] || activeTab === '__CHALLENGE.md') return;
    setSaving(true);
    try {
      const res = await fetch('/api/sandbox/files', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, path: activeTab, content: tabEdited[activeTab] }),
      });
      if (!res.ok) throw new Error(`save returned ${res.status}`);
      setTabContents((prev) => ({ ...prev, [activeTab]: tabEdited[activeTab] }));
      setTabDirty((prev) => ({ ...prev, [activeTab]: false }));
      setActionError(null);
    } catch (err) {
      console.error('Failed to save file:', err);
      setActionError('Save failed. Your changes are still in the editor; try again.');
    } finally {
      setSaving(false);
    }
  }, [sessionId, activeTab, tabDirty, tabEdited]);

  // Saves every dirty tab. Throws if any save fails, so Run and Submit never use stale files.
  const saveAllDirtyFiles = useCallback(async () => {
    const dirtyTabs = openTabs.filter(t => tabDirty[t] && t !== '__CHALLENGE.md');
    const results = await Promise.allSettled(dirtyTabs.map(async (path) => {
      const res = await fetch('/api/sandbox/files', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, path, content: tabEdited[path] }),
      });
      if (!res.ok) throw new Error(path);
      setTabContents(prev => ({ ...prev, [path]: tabEdited[path] }));
      setTabDirty(prev => ({ ...prev, [path]: false }));
    }));
    const failed = results.filter(r => r.status === 'rejected').length;
    if (failed) throw new Error(`${failed} file(s) failed to save`);
  }, [openTabs, tabDirty, tabEdited, sessionId]);

  // One submit path: save everything first, and only show "submitted" once the server took it.
  // 409 means the interview already ended (e.g. the interviewer ended it), which is final too.
  // auto: the time limit was reached, so no confirmation.
  const submitSolution = useCallback(async (opts?: { auto?: boolean }) => {
    if (submitted || submitting) return;
    if (!opts?.auto && !window.confirm('Submit your solution? This ends the interview and you will not be able to make further changes.')) return;
    setSubmitting(true);
    setActionError(null);
    try {
      await saveAllDirtyFiles();
      const res = await fetch('/api/sandbox/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: sessionId, auto: !!opts?.auto }),
      });
      if (!res.ok && res.status !== 409) throw new Error('submit failed');
      setSubmitted(true);
    } catch (err) {
      console.error('Submit failed:', err);
      setActionError('Submit failed. Your work is saved in the editor; try Submit again.');
    } finally {
      setSubmitting(false);
    }
  }, [submitted, submitting, saveAllDirtyFiles, sessionId]);

  // Warn before closing or refreshing with unsaved edits.
  useEffect(() => {
    const dirty = !submitted && openTabs.some(t => tabDirty[t] && t !== '__CHALLENGE.md');
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [openTabs, tabDirty, submitted]);

  const showTerminal = useCallback(() => {
    setTerminalVisible(true);
    setTerminalOpened(true);
    setOutputVisible(false);
  }, []);

  const showOutput = useCallback(() => {
    setOutputVisible(true);
    setTerminalVisible(false);
  }, []);

  const openChallengeBrief = useCallback(() => {
    const path = '__CHALLENGE.md';
    const desc = session?.challenges?.description ?? '';
    if (!openTabs.includes(path)) {
      setOpenTabs((prev) => [path, ...prev]);
    }
    setActiveTab(path);
    // Re-populate caches if cleared by closeTab
    setTabContents((prev) => prev[path] !== undefined ? prev : { ...prev, [path]: desc });
    setTabEdited((prev) => prev[path] !== undefined ? prev : { ...prev, [path]: desc });
    setTabDirty((prev) => prev[path] !== undefined ? prev : { ...prev, [path]: false });
  }, [openTabs, session?.challenges?.description]);

  // -- Keyboard shortcut: Ctrl+S --
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's' && activeTab && tabDirty[activeTab]) {
        e.preventDefault();
        saveFile();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [saveFile, activeTab, tabDirty]);

  // -- Auto-fetch file list when sandbox ready --
  useEffect(() => {
    if (sandboxReady) fetchFileList();
  }, [sandboxReady, fetchFileList]);

  // -- Load session + create sandbox --
  // A failed setup shows an error with Retry; it never pretends the sandbox is ready.
  useEffect(() => {
    async function load() {
      setSetupError(null);
      setLoading(true);
      try {
        const res = await fetch(`/api/sessions?id=${sessionId}`);
        if (!res.ok) {
          setSetupError('This interview link is not valid.');
          return;
        }
        const data = await res.json();
        setSession(data);

        if (data.status === 'completed') {
          setSessionEnded(true);
          return;
        }

        if (data.status === 'pending') {
          const sandboxRes = await fetch('/api/sandbox/create', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: sessionId }),
          });
          // Re-read either way: a 409 can mean another tab already started it.
          const updated = await (await fetch(`/api/sessions?id=${sessionId}`)).json();
          setSession(updated);
          if (updated.status === 'completed') {
            setSessionEnded(true);
            return;
          }
          if (updated.status !== 'active') {
            console.error('Sandbox creation failed:', sandboxRes.status);
            setSetupError('The interview environment could not be started.');
            return;
          }
        }

        setSandboxReady(true);
        fetch('/api/analysis', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session_id: sessionId, action: 'start' }),
        }).catch(() => {});
      } catch (err) {
        console.error('Failed to load session:', err);
        setSetupError('Could not reach Atrium. Check your connection.');
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [sessionId, setupAttempt]);

  // -- Open challenge brief as first tab --
  useEffect(() => {
    if (!session?.challenges?.description) return;
    const path = '__CHALLENGE.md';
    setTabContents((prev) => ({ ...prev, [path]: session.challenges.description }));
    setTabEdited((prev) => ({ ...prev, [path]: session.challenges.description }));
    setTabDirty((prev) => ({ ...prev, [path]: false }));
    if (!openTabs.includes(path)) {
      setOpenTabs((prev) => prev.includes(path) ? prev : [path, ...prev]);
      setActiveTab(path);
    }
  }, [session?.challenges?.description]); // eslint-disable-line react-hooks/exhaustive-deps

  // -- Timer --
  useEffect(() => {
    if (!session?.started_at) return;
    const start = new Date(session.started_at).getTime();
    if (sessionEnded && session.ended_at) {
      setElapsed(Math.floor((new Date(session.ended_at).getTime() - start) / 1000));
      return;
    }
    const interval = setInterval(() => {
      setElapsed(Math.floor((Date.now() - start) / 1000));
    }, 1000);
    return () => clearInterval(interval);
  }, [session?.started_at, session?.ended_at, sessionEnded]);

  // -- Session end (poll) + file changes (broadcast) --
  // No direct table reads: the public anon key can't read sessions/events (RLS). Status comes from
  // the candidate-safe session endpoint; file changes arrive on a broadcast topic from monitor.ts.
  useEffect(() => {
    const statusPoll = setInterval(async () => {
      try {
        const res = await fetch(`/api/sessions?id=${sessionId}`);
        if (!res.ok) return;
        const data = await res.json();
        if (data.status === 'completed') setSessionEnded(true);
        if (data.curveball) setCurveball(data.curveball);
      } catch { /* next poll retries */ }
    }, 5000);

    const supabase = createClient();
    const filesChannel = supabase
      .channel(`files:${sessionId}`)
      .on('broadcast', { event: 'file_change' }, ({ payload }: any) => {
        setTimeout(() => {
          fetchFileList();
          const changedName = payload?.name;
          if (changedName) {
            setOpenTabs((tabs) => {
              tabs.forEach((tabPath) => {
                if (tabPath.endsWith(changedName)) {
                  setTabDirty((d) => {
                    if (!d[tabPath]) fetchFileContent(tabPath);
                    return d;
                  });
                }
              });
              return tabs;
            });
          }
        }, 300);
      })
      .subscribe();

    return () => {
      clearInterval(statusPoll);
      filesChannel.unsubscribe();
    };
  }, [sessionId, fetchFileList, fetchFileContent]);

  // -- Time limit: submit automatically (saving unsaved edits first). The server enforces the same
  // limit a minute later in case this tab is closed or offline.
  const limitSeconds = (session?.duration_minutes || 45) * 60;
  useEffect(() => {
    if (sandboxReady && !sessionEnded && session?.started_at && elapsed >= limitSeconds) {
      submitSolution({ auto: true });
    }
  }, [elapsed, limitSeconds, sandboxReady, sessionEnded, session?.started_at, submitSolution]);

  const formatTime = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return `${m}:${sec.toString().padStart(2, '0')}`;
  };

  // Current tab data
  const currentContent = activeTab ? (tabEdited[activeTab] ?? '') : '';
  const currentDirty = activeTab ? (tabDirty[activeTab] ?? false) : false;
  const isReadOnly = activeTab === '__CHALLENGE.md';
  const tabs = openTabs.map((path) => ({ path, dirty: tabDirty[path] ?? false }));

  if (loading) {
    return (
      <div className="h-screen flex flex-col items-center justify-center gap-3 bg-[#09090b]">
        <Loader2 className="w-8 h-8 text-[#3b82f6] animate-spin" />
        <p className="text-sm text-[#a1a1aa]">Setting up your environment. This can take a minute.</p>
      </div>
    );
  }

  if (setupError) {
    return (
      <div className="h-screen flex items-center justify-center bg-[#09090b]">
        <div className="text-center max-w-md">
          <h2 className="text-xl font-semibold text-[#fafafa] mb-2">Something went wrong</h2>
          <p className="text-[#a1a1aa] text-sm mb-4" role="alert">{setupError}</p>
          <button
            onClick={() => setSetupAttempt((n) => n + 1)}
            className="px-4 py-2 text-sm rounded-md bg-[#3b82f6] text-white hover:bg-[#3b82f6]/90 transition-colors"
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  // Block access to completed sessions — interviewer can still view the dashboard
  if (sessionEnded && !sandboxReady) {
    return (
      <div className="h-screen flex items-center justify-center bg-[#09090b]">
        <div className="text-center max-w-md">
          <div className="w-16 h-16 rounded-full bg-[#71717a]/20 flex items-center justify-center mx-auto mb-4">
            <ShieldX className="w-7 h-7 text-[#71717a]" />
          </div>
          <h2 className="text-xl font-semibold text-[#fafafa] mb-2">Session Closed</h2>
          <p className="text-[#a1a1aa] text-sm">
            This interview session has been submitted and is no longer accessible. The interviewer can review your work on the dashboard.
          </p>
        </div>
      </div>
    );
  }

  const challenge = session?.challenges;

  return (
    <div className="h-screen flex flex-col bg-[#09090b] relative">
      {/* Header */}
      <header className="flex items-center justify-between px-4 py-2 border-b border-[#1e1e22] flex-shrink-0">
        <div className="flex items-center gap-3">
          <Image src="/atrium-logo.png" alt="Atrium" width={28} height={28} className="rounded-lg" />
          <span className="text-[#fafafa] font-semibold text-sm">
            {challenge?.title || 'Coding Challenge'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={async () => {
              if (!outputVisible) showOutput();
              try {
                await saveAllDirtyFiles();
              } catch {
                setActionError('Save failed, so Run was skipped. Try again.');
                return;
              }
              setActionError(null);
              setTimeout(() => outputRef.current?.run(), 0);
            }}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border transition-colors bg-[#22c55e]/10 border-[#22c55e]/30 text-[#22c55e] hover:bg-[#22c55e]/20"
          >
            <Play className="w-3.5 h-3.5" />
            Run
          </button>
          <button
            onClick={saveFile}
            disabled={!activeTab || !tabDirty[activeTab] || saving}
            className={cn(
              'flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border transition-colors',
              activeTab && tabDirty[activeTab]
                ? 'bg-[#3b82f6]/10 border-[#3b82f6]/30 text-[#3b82f6] hover:bg-[#3b82f6]/20'
                : 'bg-[#18181b] border-[#27272a] text-[#52525b] cursor-not-allowed'
            )}
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save'}
          </button>
          <button
            onClick={showOutput}
            className={cn(
              'flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border transition-colors',
              outputVisible
                ? 'bg-[#22c55e]/10 border-[#22c55e]/30 text-[#22c55e]'
                : 'bg-[#18181b] border-[#27272a] text-[#a1a1aa] hover:text-[#fafafa]'
            )}
          >
            <Play className="w-3 h-3" />
            Output
          </button>
          <button
            onClick={showTerminal}
            className={cn(
              'flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border transition-colors',
              terminalVisible
                ? 'bg-[#f97316]/10 border-[#f97316]/30 text-[#f97316]'
                : 'bg-[#18181b] border-[#27272a] text-[#a1a1aa] hover:text-[#fafafa]'
            )}
          >
            <TerminalSquare className="w-3.5 h-3.5" />
            Terminal
          </button>
          {challenge?.description && (
            <button
              onClick={openChallengeBrief}
              className={cn(
                'flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border transition-colors',
                activeTab === '__CHALLENGE.md'
                  ? 'bg-[#3b82f6]/10 border-[#3b82f6]/30 text-[#3b82f6]'
                  : 'bg-[#18181b] border-[#27272a] text-[#a1a1aa] hover:text-[#fafafa]'
              )}
            >
              <FileText className="w-3.5 h-3.5" />
              Brief
            </button>
          )}
          <button
            onClick={() => submitSolution()}
            disabled={!sandboxReady || submitted || submitting}
            className={cn(
              'flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-md border transition-all',
              sandboxReady && !submitted && !submitting
                ? 'bg-[#22c55e]/10 border-[#22c55e]/30 text-[#22c55e] hover:bg-[#22c55e]/20 shadow-[0_0_12px_rgba(34,197,94,0.2)]'
                : 'bg-[#18181b] border-[#27272a] text-[#52525b] cursor-not-allowed'
            )}
          >
            {submitted ? <CheckCircle className="w-3.5 h-3.5" /> : <Send className="w-3.5 h-3.5" />}
            {submitted ? 'Submitted' : submitting ? 'Submitting...' : 'Submit'}
          </button>
          <div className="flex items-center gap-2 text-[#a1a1aa] ml-2">
            <Clock className="w-3.5 h-3.5" />
            <span className={cn('font-mono text-xs', limitSeconds - elapsed <= 300 && !sessionEnded && !submitted && 'text-[#f59e0b]')}>{formatTime(elapsed)}</span>
            <span className="text-[#71717a] text-[10px]">/ {session?.duration_minutes || 45}m</span>
          </div>
        </div>
      </header>

      {curveball && !sessionEnded && (
        <div role="alert" className="px-4 py-2 border-b border-[#f59e0b]/30 bg-[#f59e0b]/[0.08] text-xs text-[#f59e0b]">
          <span className="font-semibold">Change from the team: {curveball.title}.</span> {curveball.message}
        </div>
      )}

      {/* IDE Layout */}
      <div className="flex-1 min-h-0">
        <Allotment>
          <Allotment.Pane minSize={180} preferredSize={220}>
            <FileExplorer
              files={fileList}
              loading={fileListLoading}
              activeFile={activeTab}
              openFiles={openTabs}
              onSelectFile={openFile}
              onRefresh={fetchFileList}
            />
          </Allotment.Pane>
          <Allotment.Pane>
            <Allotment vertical>
              <Allotment.Pane>
                <div className="flex flex-col h-full">
                  <TabBar
                    tabs={tabs}
                    activeTab={activeTab}
                    onSelectTab={setActiveTab}
                    onCloseTab={closeTab}
                  />
                  <EditorArea
                    activeTab={activeTab}
                    content={currentContent}
                    loading={fileLoading && activeTab !== '__CHALLENGE.md'}
                    readOnly={isReadOnly}
                    onChange={handleEditorChange}
                  />
                </div>
              </Allotment.Pane>
              {outputVisible && (
                <Allotment.Pane minSize={100} preferredSize={280}>
                  <OutputPanel
                    ref={outputRef}
                    sessionId={sessionId}
                    onSubmit={() => submitSolution()}
                    submitted={submitted}
                    submitting={submitting}
                  />
                </Allotment.Pane>
              )}
              {terminalOpened && (
                <Allotment.Pane minSize={100} preferredSize={280} visible={terminalVisible}>
                  <TerminalPanel sessionId={sessionId} sandboxReady={sandboxReady} />
                </Allotment.Pane>
              )}
            </Allotment>
          </Allotment.Pane>
          <Allotment.Pane minSize={280} preferredSize={360}>
            <ClaudeChat sessionId={sessionId} />
          </Allotment.Pane>
        </Allotment>
      </div>

      <StatusBar activeFile={activeTab} dirty={currentDirty} saving={saving} error={actionError} />

      {/* Session ended overlay */}
      {(sessionEnded || submitted) && (
        <div className="absolute inset-0 z-50 bg-[#09090b]/90 flex items-center justify-center">
          <div className="text-center">
            <div className={cn(
              'w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4',
              submitted ? 'bg-[#22c55e]/20' : 'bg-[#3b82f6]/20'
            )}>
              {submitted ? <CheckCircle className="w-7 h-7 text-[#22c55e]" /> : <Square className="w-7 h-7 text-[#3b82f6]" />}
            </div>
            <h2 className="text-xl font-semibold text-[#fafafa] mb-2">
              {submitted ? 'Solution Submitted' : 'Interview Ended'}
            </h2>
            <p className="text-[#a1a1aa] text-sm max-w-md">
              {submitted
                ? 'Your solution has been submitted successfully. The interviewer will review your work.'
                : 'This interview session was ended by the interviewer. If you believe this is an error, please contact them.'}
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
