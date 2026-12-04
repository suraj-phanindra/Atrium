import { supabaseAdmin } from '@/lib/supabase/server';

// Saved challenges an interviewer can start a session from (passkey-gated in proxy.ts).
export async function GET() {
  const supabase = supabaseAdmin();
  const { data, error } = await supabase.from('challenges')
    .select('id, title, config, rubrics(id)')
    .eq('config->>library', 'true')
    .order('created_at', { ascending: false });
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json((data ?? []).map((c: any) => ({
    id: c.id,
    title: c.title,
    duration_minutes: c.config?.duration_minutes ?? null,
    rubric_id: c.rubrics?.[0]?.id ?? null,
    has_curveball: !!c.config?.curveball,
    curveball_minute: c.config?.curveball?.at_minute ?? null,
  })));
}
