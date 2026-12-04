// node --experimental-strip-types src/lib/llm/pricing.check.ts
import assert from 'node:assert/strict';
import { costOf } from './pricing.ts';

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
near(costOf('claude-opus-5-5', { input_tokens: 1e6 }), 4);
near(costOf('claude-opus-5-5', { output_tokens: 1e6 }), 20);
near(costOf('claude-sonnet-5-5', { cache_read_input_tokens: 1e6, cache_creation_input_tokens: 1e6 }), 0.1 + 2.5);
near(costOf('claude-haiku-5-5', { input_tokens: 100_000, output_tokens: 1000 }), 0.01 + 0.0005);
// Above 100K prompt tokens (cache included) Haiku is priced at 5x.
near(costOf('claude-haiku-5-5', { input_tokens: 50_000, cache_read_input_tokens: 60_000 }), 5 * (0.005 + 0.0006));
near(costOf('claude-unknown', { input_tokens: 1e6 }), 0);
console.log('pricing ok');
