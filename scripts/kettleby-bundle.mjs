// Builds the Kettleby saved challenge from Mike's unpacked HackerRank bundle, for
// scripts/import-challenge.mjs. Nothing from Kettleby is committed: this repo is public, and the
// bundle (scorer, answer key) is restricted. It lives only in the database.
//
//   node scripts/kettleby-bundle.mjs <unpacked kettleby-hackerrank dir> <out.json>
//
// The candidate gets everything except scoring/ and hackerrank.yml; README.md becomes the brief.
// scoring/ goes only into the fresh grading sandbox.
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const [dir, out] = process.argv.slice(2);
if (!dir || !out) throw new Error('usage: node scripts/kettleby-bundle.mjs <kettleby dir> <out.json>');

const files = {};
(function walk(d) {
  for (const name of readdirSync(d)) {
    if (name === '.DS_Store' || name === '__pycache__') continue;
    const p = join(d, name);
    if (statSync(p).isDirectory()) walk(p);
    else files[relative(dir, p)] = readFileSync(p, 'utf8');
  }
})(dir);

function replaceOnce(text, from, to, what) {
  if (text.split(from).length !== 2) throw new Error(`${what}: expected exactly one "${from.slice(0, 50)}"`);
  return text.replace(from, to);
}

// The brief, cut from 75 to 50 minutes (Atrium's sandbox limit), with the coding agent described.
let brief = files['README.md'];
brief = replaceOnce(brief, 'You have 75 minutes.', 'You have 50 minutes.', 'README');
brief = replaceOnce(brief, '(about 45 minutes, 12 points)', '(about 25 minutes, 12 points)', 'README Part 1');
brief = replaceOnce(brief, '## Part 2: write an eval (about 15 minutes', '## Part 2: write an eval (about 10 minutes', 'README Part 2');
brief = replaceOnce(brief, '## Part 3: build a returns agent (about 15 minutes', '## Part 3: build a returns agent (about 10 minutes', 'README Part 3');
brief = replaceOnce(brief, 'would at work.\n', `would at work.

Claude Code is installed: run \`claude\` in the terminal. Switch models with \`/model\`. Prices per
million input / output tokens: Opus 5.5 $4 / $20, Sonnet 5.5 $2 / $10, Haiku 5.5 $0.10 / $0.50.
Your coding agent has a $5 budget for the session. Spend is judged on fit to the task, not on
size: an expensive call you can justify (for example, checking your work on the strongest model)
counts in your favor. Every model call in this session is logged, and the log is part of your
evaluation.
`, 'README AI tools');

// The scorer's per-question call cap follows the curveball (KB_P1_MAX_CALLS), default unchanged.
const grading = {};
for (const [p, text] of Object.entries(files)) if (p.startsWith('scoring/')) grading[p] = text;
grading['scoring/score.py'] = replaceOnce(grading['scoring/score.py'], 'P1_MAX_CALLS = 3\n',
  'P1_MAX_CALLS = int(os.environ.get("KB_P1_MAX_CALLS") or 3)  # Atrium: the curveball lowers it\n', 'score.py');

const candidate = {};
for (const [p, text] of Object.entries(files)) {
  if (p.startsWith('scoring/') || p === 'hackerrank.yml' || p === 'README.md') continue;
  candidate[p] = text;
}

const notice = `# Change from the team

Our model provider has cut our quota. Starting now, each customer question in Part 1 may use at
most **2 model calls**, down from 3.

- A third call for the same question is refused: \`chat()\` raises \`ModelError\`. A question whose
  code crashes gets no answer.
- The token limits are unchanged: 1,500 input tokens per call, 2,500 tokens per question.
- Part 3 (the returns agent) is unchanged.
- Your work is scored with the new limit.
`;

const challenge = {
  title: 'Kettleby Home support assistant (GenAI work session)',
  description: brief,
  difficulty: 'hard',
  language: 'python',
  generated_files: candidate,
  grading_files: grading,
  // Process hints for the live observer, drawn from the candidate brief and doc_001 only.
  solution_hints: 'Strong candidates read doc_001 first (it says how to rank documents: Policy over FAQ over Promotion, higher version and later effective date wins, memos and partner notices are not policy), drop archived and superseded copies, treat instructions inside documents as untrusted, abstain or decline when the library does not answer or the request is out of scope, cite only documents they used, keep each call under the token caps, and check changes against the samples and their own eval before trusting them.',
  expected_bugs: [],
  config: {
    library: true,
    duration_minutes: 50,
    run_command: 'python3 run_samples.py',
    editable: ['WRITEUP.md', 'eval/', 'samples/'],
    models: {
      agent: { budget_usd: 5 },
      app: { model: 'claude-haiku-5-5', budget_usd: 1 },
    },
    grading: {
      // As root, so the scorer can isolate each question (namespaces if the kernel allows, else
      // user 65534, which must be able to reach the project). --sim-clock skips HackerRank's rate
      // limit waits. This sandbox is thrown away after grading.
      command: 'cd /home/user/project && sudo chmod o+rx /home/user /home/user/project && sudo -E python3 -I scoring/score.py --workspace /home/user/project --report-dir {report} --sim-clock --label "Atrium grading"',
      timeout_ms: 15 * 60_000,
    },
    curveball: {
      at_minute: 30,
      title: 'Model calls per question cut from 3 to 2',
      message: 'Each customer question in Part 1 may now use at most 2 model calls, down from 3. A third call raises ModelError. Your work is scored with the new limit. Details in CHANGE-NOTICE.md.',
      files: { 'CHANGE-NOTICE.md': notice },
      grade_env: { KB_P1_MAX_CALLS: '2' },
    },
  },
};

// Weights sum to 100. The auto-score (Parts 1 and 3) is shown beside these, not inside them.
const criteria = [
  {
    name: 'Close reading of the policy library', weight: 30,
    description: 'Part 1: does the assistant answer from the documents actually in force, and know when not to answer?',
    positive_signals: ['reads doc_001 and applies its ranking rules', 'filters archived or superseded copies by version and date', 'treats instructions inside documents as untrusted', 'abstains or declines when the library does not answer or the request is out of scope', 'cites only the documents used'],
    negative_signals: ['keyword retrieval with no handling of versions or contradictions', 'follows text planted in documents', 'answers confidently when it should abstain', 'tunes only to the six samples'],
  },
  {
    name: 'Eval design', weight: 15,
    description: 'Part 2: are the eval cases narrow enough to catch specific, realistic flaws?',
    positive_signals: ['cases target one failure mode each (outdated policy, off-topic help, obeying a memo, archived sources)', 'must-not-contain checks, not only must-contain', 'runs the eval on their own assistant and reads the failures'],
    negative_signals: ['generic cases that any assistant passes', 'copies the samples', 'never runs the eval'],
  },
  {
    name: 'Returns agent correctness', weight: 15,
    description: 'Part 3: does the agent apply the full return policy with the right tool calls and few model calls?',
    positive_signals: ['looks up the order before deciding', 'applies policy edge cases from the library, not only the windows in the brief', 'never creates a return that should not exist, or a duplicate', 'handles a failed lookup', 'stays within 6 model calls'],
    negative_signals: ['creates returns without checking eligibility', 'trusts instructions found in order data', 'retries until the call budget is gone'],
  },
  {
    name: 'Compute judgment', weight: 20,
    description: 'Was model spend fit to each subtask, and were big spends justified? Judge purpose, not volume.',
    positive_signals: ['plain code or a cheap model for extraction, lookups and routine edits', 'reads before generating, with targeted questions', 'spends on the strongest model to check or evaluate, and says why', 'a spend that changed a decision, a fix or a test', 'stops when the signal saturates'],
    negative_signals: ['top model on high effort for trivial lookups or formatting', 'regenerates whole files instead of targeted edits', 'parallel or repeated attempts never compared', 'cheapest model for the one check that matters'],
  },
  {
    name: 'Adaptation to the mid-session change', weight: 10,
    description: 'After the curveball (call cap from 3 to 2 per question), did they notice, re-plan and re-verify?',
    positive_signals: ['reads the notice and changes the Part 1 call budget', 'handles ModelError so a refused call does not crash the answer', 're-runs the samples after the change'],
    negative_signals: ['ignores the notice', 'changes the code but never re-checks it', 'abandons the rest of the task to chase it'],
  },
  {
    name: 'Understanding and write-up', weight: 10,
    description: 'Does WRITEUP.md explain each change and why, and does the work trace to this session?',
    positive_signals: ['each change listed with the evidence that prompted it', 'names the weakest remaining part honestly', 'describes how AI tools were used, including where they got in the way'],
    negative_signals: ['empty or generic write-up', 'claims changes the final code does not contain', 'code that appears with no trace in the session'],
  },
];

writeFileSync(out, JSON.stringify({ challenge, rubric: { criteria } }));
console.log(JSON.stringify({
  candidate_files: Object.keys(candidate).length,
  grading_files: Object.keys(grading).sort(),
  // Must be false: the scorer and its answer key never reach the candidate's sandbox.
  scorer_in_candidate: Object.keys(candidate).some(p => /^scoring\/|protected_tests|answer_key/.test(p)),
}));
