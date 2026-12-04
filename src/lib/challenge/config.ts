// Settings for a saved challenge (challenges.config). Architect-generated challenges have none, and
// every field is optional, so they keep today's behavior.
export interface ChallengeConfig {
  library?: boolean; // offered under "Saved challenges" on the sessions page
  duration_minutes?: number;
  run_command?: string; // what Run executes, instead of guessing an entry point
  // Paths (prefixes) whose candidate edits are deliverables, applied in grading even though the
  // challenge ships a version of them (a write-up, eval cases).
  editable?: string[];
  // Metered model access through /api/llm. No real key enters the sandbox.
  models?: {
    agent?: { budget_usd: number }; // Claude Code in the candidate's terminal
    app?: { model: string; budget_usd: number }; // the model the candidate's own code calls (MODEL_* env)
  };
  // Grade with the challenge's own scorer instead of a test runner. {report} is replaced by a
  // directory the scorer writes run.json into.
  grading?: { command: string; timeout_ms?: number };
  curveball?: {
    at_minute: number; // fires on its own then; the interviewer can fire it earlier
    title: string;
    message: string;
    files?: Record<string, string>; // written into the candidate's project, and into grading
    grade_env?: Record<string, string>; // passed to the grading command once it has fired
  };
}

export function configOf(challenge: { config?: unknown } | null | undefined): ChallengeConfig {
  const c = challenge?.config;
  return c && typeof c === 'object' ? (c as ChallengeConfig) : {};
}

// When the curveball fires on its own; null if the challenge has none or the clock hasn't started.
export function curveballDueMs(s: { started_at: string | null; challenges?: unknown }): number | null {
  const cb = configOf(s.challenges as any).curveball;
  if (!cb || !s.started_at) return null;
  return new Date(s.started_at).getTime() + cb.at_minute * 60_000;
}

export function isEditable(path: string, cfg: ChallengeConfig) {
  return (cfg.editable ?? []).some(p => path === p || (p.endsWith('/') && path.startsWith(p)));
}

// Sandbox environment for a challenge with metered models. Claude Code reads ANTHROPIC_*, the
// candidate's own code reads MODEL_* (Kettleby's model_client.py). Both carry only the session token.
export function sandboxEnv(cfg: ChallengeConfig, token: string): Record<string, string> {
  const env: Record<string, string> = {};
  if (cfg.models?.agent) {
    Object.assign(env, {
      ANTHROPIC_BASE_URL: `${PUBLIC_URL}/api/llm/agent`,
      ANTHROPIC_AUTH_TOKEN: token,
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-5-5',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-5-5',
    });
  }
  if (cfg.models?.app) {
    Object.assign(env, {
      MODEL_BASE_URL: `${PUBLIC_URL}/api/llm/app`,
      MODEL_API_KEY: token,
      MODEL_API_STYLE: 'anthropic',
      MODEL_NAME: cfg.models.app.model,
    });
  }
  return env;
}

export const PUBLIC_URL = (process.env.ATRIUM_PUBLIC_URL || 'https://atrium.fly.dev').replace(/\/$/, '');
