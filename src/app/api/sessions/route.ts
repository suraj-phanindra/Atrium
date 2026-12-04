import { cookies } from 'next/headers';
import { supabaseAdmin } from '@/lib/supabase/server';
import { clampDuration } from '@/lib/session/duration';
import { enforceDeadline } from '@/lib/session/finalize';
import { enforceCurveball, curveballNotice } from '@/lib/session/curveball';
import { PASSKEY_COOKIE, isUnlocked } from '@/lib/passkey';

export async function GET(req: Request) {
  const supabase = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const id = searchParams.get('id');

  if (id) {
    const { data, error } = await supabase
      .from('sessions')
      .select('*, challenges(*), rubrics(*)')
      .eq('id', id)
      .single();

    if (error) return Response.json({ error: 'Session not found' }, { status: 404 });

    // Past the time limit: submit on the candidate's behalf, then report the session as ended.
    if (await enforceDeadline(data)) {
      data.status = 'completed';
      data.ended_at = new Date().toISOString();
    }
    // Due and not yet fired (a restart lost the timer): fire it now. The candidate's status poll
    // comes through here, so the notice shows on the next poll.
    await enforceCurveball(data);

    // Candidates load this too. Without the interviewer passkey, return only what the candidate
    // page shows: no solution hints, expected bugs, rubric, resume or JD.
    if (!(await isUnlocked((await cookies()).get(PASSKEY_COOKIE)?.value))) {
      const c = data.challenges;
      return Response.json({
        id: data.id,
        status: data.status,
        duration_minutes: data.duration_minutes,
        started_at: data.started_at,
        ended_at: data.ended_at,
        challenges: c ? { title: c.title, description: c.description } : null,
        curveball: curveballNotice(data),
      });
    }
    // A saved challenge's scorer and answer key stay server-side, even for the interviewer.
    if (data.challenges) delete data.challenges.grading_files;
    return Response.json(data);
  }

  const { data, error } = await supabase
    .from('sessions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(20);

  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json(data);
}

export async function POST(req: Request) {
  const supabase = supabaseAdmin();
  const body = await req.json();

  const { data, error } = await supabase
    .from('sessions')
    .insert({
      interviewer_id: body.interviewer_id || 'anonymous',
      candidate_name: body.candidate_name || null,
      challenge_id: body.challenge_id || null,
      rubric_id: body.rubric_id || null,
      duration_minutes: clampDuration(body.duration_minutes),
    })
    .select()
    .single();

  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json(data, { status: 201 });
}
