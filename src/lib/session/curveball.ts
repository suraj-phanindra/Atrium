import { supabaseAdmin } from '@/lib/supabase/server';
import { getOrReconnectSandbox } from '@/app/api/sandbox/create/route';
import { configOf, curveballDueMs } from '@/lib/challenge/config';

// A mid-session change of requirements (challenges.config.curveball). It fires once: on its own at
// at_minute (a server timer, plus a check on every poll in case a restart lost the timer), or
// earlier when the interviewer presses the button. Grading applies it only if it fired.

export type FireResult = { fired: true; at: string } | { fired: false; reason: string };

export async function fireCurveball(sessionId: string, by: 'auto' | 'interviewer'): Promise<FireResult> {
  const supabase = supabaseAdmin();
  const { data: s } = await supabase.from('sessions').select('status, curveball_at, challenges(config)').eq('id', sessionId).maybeSingle();
  const cb = configOf((s as any)?.challenges).curveball;
  if (!s || !cb) return { fired: false, reason: 'This challenge has no curveball.' };
  if (s.curveball_at) return { fired: false, reason: 'The curveball has already been thrown.' };

  // The one claim: only an active session without a curveball gets one, so a timer racing the
  // button (or two clicks) fires it once.
  const at = new Date().toISOString();
  const { data: claimed } = await supabase.from('sessions').update({ curveball_at: at })
    .eq('id', sessionId).eq('status', 'active').is('curveball_at', null).select('id').maybeSingle();
  if (!claimed) return { fired: false, reason: 'The session is not active, or the curveball was already thrown.' };

  const written: string[] = [];
  const info = await getOrReconnectSandbox(sessionId);
  for (const [path, content] of Object.entries(cb.files ?? {})) {
    try {
      await info?.sandbox.files.write(`/home/user/project/${path}`, content);
      if (info) written.push(path);
    } catch (e) {
      console.error('[curveball] file write failed:', path, e);
    }
  }
  const { error } = await supabase.from('events').insert({
    session_id: sessionId,
    event_type: 'curveball',
    raw_content: `Curveball (${by === 'auto' ? 'automatic' : 'thrown by the interviewer'}): ${cb.title}. ${cb.message}`,
    metadata: { by, title: cb.title, message: cb.message, files: written },
  });
  if (error) console.error('[curveball] event insert failed:', error.message);
  return { fired: true, at };
}

// Called from polls: fire it if it's due and a lost timer didn't. Updates s.curveball_at in place
// when it fires here, so the caller's response already shows it.
export async function enforceCurveball(s: { id: string; status: string; started_at: string | null; curveball_at?: string | null; challenges?: unknown }) {
  if (s.status !== 'active' || s.curveball_at) return;
  const due = curveballDueMs(s);
  if (due === null || Date.now() < due) return;
  const r = await fireCurveball(s.id, 'auto').catch(e => { console.error('[curveball] auto fire failed:', e); return null; });
  if (r?.fired) s.curveball_at = r.at;
}

// What the candidate page shows once it has fired.
export function curveballNotice(s: { curveball_at?: string | null; challenges?: unknown }) {
  const cb = configOf(s.challenges as any).curveball;
  return s.curveball_at && cb ? { at: s.curveball_at, title: cb.title, message: cb.message } : null;
}
