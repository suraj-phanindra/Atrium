import Anthropic from '@anthropic-ai/sdk';
import { supabaseAdmin } from '@/lib/supabase/server';
import { isPastDeadline } from '@/lib/session/duration';

const anthropic = new Anthropic({
  apiKey: process.env.CANDIDATE_ANTHROPIC_KEY,
});

const MAX_MESSAGES = 40;
const MAX_CHARS = 8000;

type ChatMessage = { role: 'user' | 'assistant'; content: string };
// The client resends the whole history every turn, so a long chat is trimmed, never rejected:
// the last 40 messages, each clipped, starting at a user turn and ending with one.
function trimMessages(m: unknown): ChatMessage[] | null {
  if (!Array.isArray(m)) return null;
  const msgs = m
    .filter(x => (x?.role === 'user' || x?.role === 'assistant') && typeof x.content === 'string' && x.content)
    .slice(-MAX_MESSAGES)
    .map(x => ({ role: x.role, content: x.content.slice(0, MAX_CHARS) }) as ChatMessage);
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  return msgs.length && msgs[msgs.length - 1].role === 'user' ? msgs : null;
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const session_id = body.session_id;
  const messages = trimMessages(body.messages);
  if (typeof session_id !== 'string' || !messages) {
    return Response.json({ error: 'Invalid request' }, { status: 400 });
  }

  // The tutor bills CANDIDATE_ANTHROPIC_KEY and has no passkey, so only serve live interviews.
  // The challenge text comes from the database: taking it from the browser let a candidate
  // rewrite the tutor's instructions.
  const { data: session } = await supabaseAdmin()
    .from('sessions').select('status, started_at, duration_minutes, challenges(description)').eq('id', session_id).maybeSingle();
  if (session?.status !== 'active' || isPastDeadline(session)) {
    return Response.json({ error: 'No active interview session' }, { status: 403 });
  }
  const challenge_context = (session as any).challenges?.description as string | undefined;

  const systemPrompt = `You are a helpful AI tutor embedded in a coding challenge environment.

${challenge_context ? `## Challenge Context\n${challenge_context}\n` : ''}
## STRICT RULES — You MUST follow these:
1. NEVER provide complete solutions or full file rewrites. You are a tutor, not a solver.
2. NEVER write more than 10 lines of code in a single response. Show snippets, not solutions.
3. When asked to "fix it" or "solve it" or "write the code", REFUSE politely and instead:
   - Ask what they've tried so far
   - Point them to the relevant part of the code
   - Explain the concept they need
   - Give a small hint or pseudocode
4. Guide their thinking with questions: "What do you think happens when...?", "Have you checked...?"
5. You may explain error messages, clarify documentation, and describe approaches.
6. You may show small code snippets (1-5 lines) to illustrate a concept.
7. If the candidate is stuck, give progressively bigger hints, but never the answer.
8. Be encouraging but honest. Acknowledge when they're on the right track.`;

  const apiMessages = messages.map(m => ({ role: m.role, content: m.content }));

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
        const response = anthropic.messages.stream({
          model: 'claude-sonnet-5-5',
          max_tokens: 4000, // tutor answers are short by design
          output_config: { effort: 'low' },
          system: systemPrompt,
          messages: apiMessages,
        });

        let fullResponse = '';

        for await (const event of response) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            fullResponse += event.delta.text;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'text', content: event.delta.text })}\n\n`));
          }
        }

        controller.enqueue(encoder.encode(`data: [DONE]\n\n`));
        controller.close();

        // Log the interaction as an event for the observer to see
        const supabase = supabaseAdmin();
        const userMessage = messages[messages.length - 1].content;
        await supabase.from('events').insert({
          session_id,
          event_type: 'claude_code_event',
          raw_content: `Candidate asked the tutor: ${userMessage}\n\nTutor replied: ${fullResponse.slice(0, 4000)}`,
          metadata: { source: 'claude_chat', response_length: fullResponse.length },
        });
      } catch (err) {
        console.error('[claude-chat] stream failed:', err);
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'error', message: 'The tutor is unavailable right now. Try again.' })}\n\n`));
          controller.close();
        } catch { /* stream already closed */ }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    },
  });
}
