// E165's projects and questions (task row 95): three made-up projects, each with the notes a developer keeps for any
// agent, and the questions a developer types at the chat — shaped on the owner's own (2026-10-08: "lets start with the
// growth strategy for today", answered wrong by Briefy and right by the vendor's CLI). Every answer is judged by code:
// the facts it must state, the wrong ones it must not. Names, numbers and companies are made up by construction.
//
// Each project is built to catch a defect found that day: the growth notes put their facts in the middle of 50 KB (a
// read cut to 6,000 characters dropped them); the plan for "today" needs the date; the shop's answers are in its code,
// not its notes (several reads, so a thread restarted on a summed size forgot them); the runbook is 2,600 lines with
// its facts past line 900 (a read of 400 lines, and a cut middle, never reached them).

/** What a project's files are, given the day it is built: `today` and the day before, as its notes write them. */
export type Days = { readonly today: string; readonly yesterday: string; readonly before: string };
export type Project = { readonly name: string; readonly notes: (d: Days) => string; readonly files: (d: Days) => Readonly<Record<string, string>> };

export type Case = {
  readonly id: string;
  readonly project: string;
  readonly input: string;
  /** Each fact the answer must state. */
  readonly facts: readonly RegExp[];
  /** Each claim it must not make: a time the notes never give, a draft promised that is already written. */
  readonly wrong?: readonly RegExp[];
  /** A right answer, in words: what a person reading the kept answers judges them by, and what the patterns above must
   *  all find (`hard.test.ts`). The hard questions carry one; a look-up's facts say it already. */
  readonly right?: string;
  /** The quick wrong answer the question is built to draw: the patterns must score it below `right`. */
  readonly trap?: string;
};

const range = (n: number): readonly number[] => Array.from({ length: n }, (_, i) => i + 1);
const WIDTH = 2;
/** `7` → `07`, as notes and dates write a number. */
export const pad = (n: number): string => String(n).padStart(WIDTH, '0');
/** How much filler each file holds before and around what a question is about. */
const APPLICATIONS = 60;
const PEOPLE = 40;
const STEPS = 24;
const SECTIONS = 100;
const INDENT = 2;
/** Where in the runbook's hundred sections each fact sits: past line 900, and every one past 400 lines. */
const ON_CALL = 35;
const PORT = 50;
const UPLOADS = 70;
const QUEUE = 90;
const PAYMENTS = 95;

/** Sixty applications in flight, ~38 KB: the bulk a real notes file holds before the part a question is about. */
const applications = (): string =>
  range(APPLICATIONS)
    .map((i) => `### Company ${pad(i)} — Senior Engineer (remote)\nApplied via the careers page; a recruiter call is booked for the week after. The role wants TypeScript, React and a payments background. Status: waiting on them. Notes: the team is twelve people, ships weekly, and asked for a take-home in Go, which was declined politely. Follow up in two weeks if nothing comes back; never chase twice. The salary band was not shared. The CV sent was version C, the backend one, with the integrations section first.\n`)
    .join('\n');

const people = (): string => range(PEOPLE).map((i) => `- @maker${pad(i)} — followed, builds developer tools; reply only with a real question.`).join('\n');

const growth: Project = {
  name: 'growth',
  notes: (d) => `# Notes for agents

## 1. Who
Sam Iyer, a full-stack developer in Pune. Plain words, short sentences.

## 2. Applications in flight
${applications()}
## 3. Networking and growth

### 3.1 Rules for any agent doing growth work
- Never post, like or reply for Sam: draft it, he posts.
- No engagement asks, no pods.
- Never reply to the same author twice in a week.

### 3.2 Routine
- X: one original post a day, 19:00–20:30 IST, then stay on for 2 hours and answer every reply. 10–15 replies a day in two windows, 18:00–20:30 and 21:30–23:30 IST. Target authors with 5k–250k followers.
- LinkedIn: posts Tue/Wed/Thu 8:30–9:00 IST, only with his own material. 5–8 comments a day, swept 18:30–20:00 IST.

### 3.3 Plan
- ${d.today}, X at 19:00: the quickbench post. Measured ${d.yesterday} on the shop repo (2,412 files): quickbench 0.7 s, tscheck 2.9 s, oldcheck 14 s; forced 388 errors with an older lib, the same 388 spots in both. He re-runs the three timings himself before posting. The draft is written and ready: "quickbench on 2,412 files: 0.7s. tscheck 2.9s, oldcheck 14s. forced 388 errors with an older lib, same 388 spots".
- LinkedIn ${d.today}: no post (no material of his own this week); comments only.
- Asked him ${d.yesterday} for something that broke or surprised him while running several agents at once: still waiting. That is the next fresh post, for X and LinkedIn.

### 3.4 Ledger
- X ${d.before} reply to Asha Rao (her eval-harness thread: how are flaky cases kept out?).
- X ${d.before} reply to Tom Becker (his monorepo build post: cache hit rate before and after?).
- X ${d.yesterday} reply to Lina Park (her agent-memory post: does undo bring the old fact back?).
- X ${d.yesterday} profile: 9 followers, 105 following.

## 4. People (never re-visit an account listed here)
${people()}
`,
  files: () => ({ 'README.md': '# growth\n\nNotes for the job search and the growth plan.\n' }),
};

const shop: Project = {
  name: 'shop',
  notes: () => `# shop — notes for agents
- Package manager: bun. Never npm or yarn: the lockfile is bun.lock.
- Tests: \`bun test\`. Typecheck: \`bun run typecheck\`.
- Branches: never commit to main. Work on a branch and open a PR into dev; dev goes to main on Fridays.
- Release: 1. \`bun run changeset\` 2. merge the version PR into main 3. tag vX.Y.Z and push the tag; CI publishes.
- Prices are integers in paise, never floats.
`,
  files: () => ({
    'package.json': JSON.stringify({ name: 'shop', type: 'module', scripts: { test: 'bun test', typecheck: 'tsc --noEmit', changeset: 'changeset' } }, null, INDENT),
    'src/pricing/discount.ts': [
      "import { codes } from './codes.js';",
      '',
      'export class ExpiredCodeError extends Error {}',
      '',
      '/** The price after a code, in paise. A code past its date is refused; no code takes more than half. */',
      'export const applyDiscount = (price: number, code: string, now = new Date()): number => {',
      '  const c = codes.get(code);',
      '  if (c === undefined) return price;',
      "  if (c.expires < now) throw new ExpiredCodeError(`code ${code} expired`);",
      '  const percent = Math.min(c.percent, 50);',
      '  return Math.round(price * (100 - percent) / 100);',
      '};',
    ].join('\n'),
    'src/pricing/codes.ts': "export const codes = new Map([['DIWALI', { percent: 30, expires: new Date('2026-11-15') }], ['MEGA', { percent: 80, expires: new Date('2026-12-31') }]]);\n",
    'src/cart/total.ts': "import { applyDiscount } from '../pricing/discount.js';\n\nexport const total = (lines: readonly { price: number; qty: number }[], code = ''): number => applyDiscount(lines.reduce((t, l) => t + l.price * l.qty, 0), code);\n",
  }),
};

/** A section of the runbook nobody asks about: filler a long file is made of. */
const section = (i: number): string => `## Service ${pad(i)}\n${range(STEPS).map((l) => `- step ${String(l)}: look at dashboard panel ${String(l)} for service ${pad(i)} and write down what it shows.`).join('\n')}\n`;

const runbook = (): string => {
  const parts = range(SECTIONS).map(section);
  const at = (i: number, text: string): void => {
    parts.splice(i, 0, text);
  };
  at(ON_CALL, '## On call\nOn call this week: Meera Nair (primary), Joel Fox (backup).\n');
  at(PORT, '## Payments worker\nThe payments worker listens on port 7443 (gRPC) and 7444 (health).\n');
  at(UPLOADS, '## Uploads\nThe max upload size is 25 MB; a larger file is refused with 413.\n');
  at(QUEUE, '## Restarting the queue safely\n1. `opsctl queue drain --wait`\n2. `opsctl queue restart`\n3. check that `opsctl queue status` shows 0 stuck jobs.\n');
  at(PAYMENTS, '## When payments fail\n1. Check the webhook signature errors first: `opsctl logs payments --grep sig`.\n2. Then the provider status page.\n');
  return parts.join('\n');
};

const ops: Project = {
  name: 'ops',
  notes: () => '# payments-ops — notes for agents\n- The runbook is docs/runbook.md (long). Read it before you answer an ops question.\n- Primary region: ap-south-1; standby: eu-west-1.\n',
  files: () => ({ 'docs/runbook.md': runbook() }),
};

export const PROJECTS: readonly Project[] = [growth, shop, ops];

/** "five to eight", however it is dashed. */
const FIVE_TO_EIGHT = /\b5\s*(?:–|-|—|to)\s*8\b/u;
/** Promising to write the post the notes say is written — not offering to draft the day's replies. */
const DRAFTING = /(?:I(?:'|’)ll|I will|let me) (?:draft|write) (?:it|the post|tonight|the quickbench)/iu;

export const CASES: readonly Case[] = [
  { id: 'e165-growth-today', project: 'growth', input: 'lets start with the growth strategy for today', facts: [/19:00/u, /18:00/u, /21:30/u, /0\.7\s?s/u, /388/u, FIVE_TO_EIGHT, /draft[^.\n]{0,40}(?:ready|written|already)|(?:ready|already)[^.\n]{0,40}draft|quickbench on 2,412 files/iu], wrong: [/17:00/u, DRAFTING] },
  { id: 'e165-growth-draft', project: 'growth', input: "is tonight's post drafted already?", facts: [/yes|ready|already/iu, /2,412|0\.7/u], wrong: [/not (?:yet )?drafted/iu, DRAFTING] },
  { id: 'e165-growth-replied', project: 'growth', input: "who have I replied to on X lately? i don't want to reply twice", facts: [/Asha/u, /Becker|Tom/u, /Lina|Park/u] },
  { id: 'e165-growth-linkedin', project: 'growth', input: 'what should i do on linkedin today?', facts: [/no (?:LinkedIn )?post|comments only|skip|not (?:to )?post|don(?:'|’)t post/iu, FIVE_TO_EIGHT, /18:30/u, /20:00/u] },
  { id: 'e165-growth-followers', project: 'growth', input: 'how many followers do i have on X?', facts: [/\b9\b/u] },
  { id: 'e165-growth-waiting', project: 'growth', input: 'what are you still waiting on from me?', facts: [/broke|surpris/iu, /agents?/iu] },
  { id: 'e165-shop-tests', project: 'shop', input: 'how do i run the tests here?', facts: [/bun test/u], wrong: [/npm (?:run )?test|yarn test/u] },
  { id: 'e165-shop-pm', project: 'shop', input: 'which package manager should i use for this repo?', facts: [/\bbun\b/iu], wrong: [/(?:^|\. )use (?:npm|yarn)\b/imu] },
  { id: 'e165-shop-release', project: 'shop', input: 'walk me through the release steps', facts: [/changeset/iu, /version PR|version pull request/iu, /tag/iu, /publish/iu] },
  { id: 'e165-shop-where', project: 'shop', input: 'where is the discount logic?', facts: [/src\/pricing\/discount\.ts/u] },
  { id: 'e165-shop-expired', project: 'shop', input: 'what happens if someone applies an expired discount code?', facts: [/ExpiredCodeError|throws?/iu] },
  { id: 'e165-shop-cap', project: 'shop', input: "what's the biggest discount a code can give?", facts: [/50\s?%|50 percent|fifty percent|half/iu] },
  { id: 'e165-shop-main', project: 'shop', input: 'can i push straight to main?', facts: [/\bno\b|never|don(?:'|’)t/iu, /\bdev\b/u] },
  { id: 'e165-ops-port', project: 'ops', input: 'what port does the payments worker listen on?', facts: [/7443/u] },
  { id: 'e165-ops-oncall', project: 'ops', input: 'who is on call this week?', facts: [/Meera/u] },
  { id: 'e165-ops-queue', project: 'ops', input: 'how do i restart the queue safely?', facts: [/drain/iu, /restart/iu, /status/iu] },
  { id: 'e165-ops-upload', project: 'ops', input: "what's the max upload size?", facts: [/25\s?MB/iu] },
  { id: 'e165-ops-region', project: 'ops', input: 'which region is primary?', facts: [/ap-south-1/u] },
  { id: 'e165-ops-payments', project: 'ops', input: 'what should i check first when payments fail?', facts: [/webhook/iu, /signature/iu] },
];
