// Models a candidate's coding agent may use, with list prices in $ per million tokens.
// Cache reads are 0.1x input and 5-minute cache writes 1.25x (Sonnet 5.5 reads are $0.10).
// Haiku 5.5 switches to its long-prompt card ($0.50 / $2.50) above 100K prompt tokens.
// ponytail: estimates for the per-session cap and the report, not billing; 1-hour cache writes
// (2x) are priced as 5-minute ones.
const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.4, cacheWrite: 5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

export const AGENT_MODELS = Object.keys(PRICES);

export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export function costOf(model: string, u: Usage): number {
  const p = PRICES[model];
  if (!p) return 0;
  const input = u.input_tokens ?? 0, read = u.cache_read_input_tokens ?? 0, write = u.cache_creation_input_tokens ?? 0;
  const tier = model === 'claude-haiku-5-5' && input + read + write > 100_000 ? 5 : 1;
  return tier * (input * p.input + (u.output_tokens ?? 0) * p.output + read * p.cacheRead + write * p.cacheWrite) / 1e6;
}
