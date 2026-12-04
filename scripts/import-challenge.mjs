// Inserts (or updates, matched by title) a saved challenge and its rubric. Runs where the
// Supabase service-role key already is, e.g. on the Fly machine:
//   node import-challenge.mjs challenge.json
// The JSON is { challenge: {...challenges columns}, rubric: { criteria } }, as written by
// scripts/kettleby-bundle.mjs.
import { readFileSync } from 'node:fs';

const { challenge, rubric } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set');
const api = `${url}/rest/v1`;
const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Prefer: 'return=representation' };

async function call(method, path, body) {
  const res = await fetch(`${api}/${path}`, { method, headers, body: body && JSON.stringify(body) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path.split('?')[0]}: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

const [existing] = await call('GET', `challenges?select=id&title=eq.${encodeURIComponent(challenge.title)}`);
let id, rubricId;
if (existing) {
  id = existing.id;
  await call('PATCH', `challenges?id=eq.${id}`, challenge);
  const [r] = await call('PATCH', `rubrics?challenge_id=eq.${id}`, { criteria: rubric.criteria, total_weight: 100 });
  rubricId = r?.id ?? (await call('POST', 'rubrics', { challenge_id: id, criteria: rubric.criteria, total_weight: 100 }))[0].id;
} else {
  id = (await call('POST', 'challenges', challenge))[0].id;
  rubricId = (await call('POST', 'rubrics', { challenge_id: id, criteria: rubric.criteria, total_weight: 100 }))[0].id;
}
console.log(JSON.stringify({ challenge_id: id, rubric_id: rubricId, updated: !!existing }));
