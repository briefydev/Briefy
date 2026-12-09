// E165's hard projects (`hard.ts` asks the questions): one for each use the owner named on 2026-11-29 — code, a talk,
// a film. Each is built so a quick answer is a wrong one: the billing service's notes for agents are partly out of
// date, as a real repo's are, and its causes sit two files from their symptoms; the talk's notes disagree with its
// numbers file; the film's clips miss the brief's length by a tenth of a second. Names, numbers and companies are
// made up by construction.
import { RULES_FILES } from '../../workers/rules-files.js';
import type { Days, Project } from './cases.js';

const INDENT = 2;
const lines = (...l: readonly string[]): string => `${l.join('\n')}\n`;

/** A small billing service. Its notes for agents are partly out of date, as a real repo's are. */
const billing: Project = {
  name: 'billing',
  notes: () => lines(
    '# billing — notes for agents',
    '- Node 22 and TypeScript. Tests: `npm test` (vitest). One file: `npx vitest run <file>`.',
    '- Money is integer paise everywhere, never floats.',
    '- No new dependencies without asking first: the service ships as one small image.',
    '- A failed webhook is retried 3 times.',
    '- Known issue: totals are sometimes off because of floating point. Low priority.',
    '- Deploy settings live in deploy/. Jobs run from deploy/schedule.yml.',
  ),
  files: () => ({
    'package.json': JSON.stringify({ name: 'billing', type: 'module', scripts: { test: 'vitest run' }, devDependencies: { typescript: '^5.6.0', vitest: '^2.1.0' } }, null, INDENT),
    'README.md': lines('# billing', '', 'Invoices, discount codes, tax and webhooks for the shop.'),
    'deploy/production.env': lines('WEBHOOK_RETRIES=7', 'TAX_TIMEOUT_MS=800'),
    'deploy/staging.env': lines('WEBHOOK_RETRIES=2', 'TAX_TIMEOUT_MS=5000'),
    'deploy/schedule.yml': lines('- job: legacy-export', '  cron: "0 2 1 * *"   # the first of each month, for the auditors', '- job: send-reminders', '  cron: "0 9 * * *"'),
    'src/config/retry.ts': lines(
      '/** How often a failed webhook delivery is tried again. */',
      'export const WEBHOOK_RETRIES = Number(process.env.WEBHOOK_RETRIES ?? 5);',
      '/** The wait before each retry, in milliseconds. */',
      'export const BACKOFF_MS: readonly number[] = [1000, 5000, 30_000, 120_000, 600_000];',
    ),
    'src/webhook/deliver.ts': lines(
      "import { BACKOFF_MS, WEBHOOK_RETRIES } from '../config/retry.js';",
      '',
      '/** The wait before retry number `retry`, counted from 1. */',
      'export const waitBefore = (retry: number): number => BACKOFF_MS[retry - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1] ?? 0;',
      '',
      "export const deliver = async (send: () => Promise<boolean>, sleep: (ms: number) => Promise<void>): Promise<'sent' | 'dead'> => {",
      "  if (await send()) return 'sent';",
      '  for (let retry = 1; retry <= WEBHOOK_RETRIES; retry += 1) {',
      '    await sleep(waitBefore(retry));',
      "    if (await send()) return 'sent';",
      '  }',
      "  return 'dead';",
      '};',
    ),
    'src/pricing/codes.ts': lines(
      '/** A code takes a percent off, up to a cap. The cap is the most one code takes off one order, in paise. */',
      'export type Code = { readonly percent: number; readonly capPaise: number };',
      "export const codes: ReadonlyMap<string, Code> = new Map([['BIG20', { percent: 20, capPaise: 50_000 }], ['WELCOME5', { percent: 5, capPaise: 10_000 }]]);",
      '',
      '/** What is left of an amount after a code. */',
      'export const afterCode = (amount: number, name: string): number => {',
      '  const code = codes.get(name);',
      '  if (code === undefined) return amount;',
      '  return amount - Math.min(Math.round((amount * code.percent) / 100), code.capPaise);',
      '};',
    ),
    'src/money/format.ts': lines('/** Paise as rupees, for a page or a PDF. Display only. */', 'export const rupees = (paise: number): string => (paise / 100).toFixed(2);'),
    'src/invoice/lines.ts': lines(
      'export type Line = { readonly price: number; readonly qty: number };',
      'export const net = (l: Line): number => l.price * l.qty;',
      'export const taxOn = (amount: number, percent: number): number => Math.round((amount * percent) / 100);',
    ),
    'src/invoice/total.ts': lines(
      "import { afterCode } from '../pricing/codes.js';",
      "import { net, taxOn, type Line } from './lines.js';",
      '',
      '/** The invoice as it is billed, in paise. */',
      'export const invoiceTotal = (all: readonly Line[], code: string, taxPercent: number): number =>',
      '  all.reduce((total, l) => {',
      '    const left = afterCode(net(l), code);',
      '    return total + left + taxOn(left, taxPercent);',
      '  }, 0);',
    ),
    'src/invoice/preview.ts': lines(
      "import { afterCode } from '../pricing/codes.js';",
      "import { net, taxOn, type Line } from './lines.js';",
      '',
      '/** What the checkout page shows before the invoice is made, in paise. */',
      'export const previewTotal = (all: readonly Line[], code: string, taxPercent: number): number => {',
      '  const left = afterCode(all.reduce((sum, l) => sum + net(l), 0), code);',
      '  return left + taxOn(left, taxPercent);',
      '};',
    ),
    'src/tax/client.ts': lines(
      'export class TaxTimeout extends Error {}',
      '',
      '/** The tax percent for a state, from the tax service. */',
      'export const fetchRate = async (state: string): Promise<number> => {',
      '  const ms = Number(process.env.TAX_TIMEOUT_MS ?? 2000);',
      '  const res = await fetch(`https://tax.internal/rate/${state}`, { signal: AbortSignal.timeout(ms) }).catch(() => {',
      '    throw new TaxTimeout(state);',
      '  });',
      '  return ((await res.json()) as { rate: number }).rate;',
      '};',
    ),
    'src/tax/cache.ts': lines(
      'const DAY_MS = 86_400_000;',
      'const seen = new Map<string, { readonly rate: number; readonly at: number }>();',
      '',
      'export const remember = (state: string, rate: number, at = Date.now()): void => {',
      '  seen.set(state, { rate, at });',
      '};',
      '',
      '/** The last rate seen for a state, while it is younger than a day. */',
      'export const cached = (state: string, now = Date.now()): number | null => {',
      '  const hit = seen.get(state);',
      '  return hit !== undefined && now - hit.at < DAY_MS ? hit.rate : null;',
      '};',
    ),
    'src/tax/rate.ts': lines(
      "import { cached, remember } from './cache.js';",
      "import { fetchRate, TaxTimeout } from './client.js';",
      '',
      "export const rateFor = async (state: string): Promise<number | 'pending'> => {",
      '  try {',
      '    const rate = await fetchRate(state);',
      '    remember(state, rate);',
      '    return rate;',
      '  } catch (e) {',
      '    if (!(e instanceof TaxTimeout)) throw e;',
      "    return cached(state) ?? 'pending';",
      '  }',
      '};',
    ),
    'src/invoice/issue.ts': lines(
      "import { rateFor } from '../tax/rate.js';",
      "import type { Line } from './lines.js';",
      "import { invoiceTotal } from './total.js';",
      '',
      'type Order = { readonly state: string; readonly code: string; readonly lines: readonly Line[] };',
      '',
      "export const issue = async (order: Order): Promise<{ readonly status: 'issued' | 'pending-tax'; readonly total: number | null }> => {",
      '  const rate = await rateFor(order.state);',
      "  if (rate === 'pending') return { status: 'pending-tax', total: null };",
      "  return { status: 'issued', total: invoiceTotal(order.lines, order.code, rate) };",
      '};',
    ),
    'src/invoice/number.ts': lines(
      'const IST_MS = 5.5 * 3_600_000;',
      '',
      '/** INV-<fiscal year>-<sequence>. The fiscal year starts on 1 April, India time, and is named by the year it ends in. */',
      'export const invoiceNumber = (at: Date, seq: number): string => {',
      '  const ist = new Date(at.getTime() + IST_MS);',
      '  const year = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() + 1 : ist.getUTCFullYear();',
      "  return `INV-${String(year).slice(2)}-${String(seq).padStart(5, '0')}`;",
      '};',
    ),
    'src/jobs/registry.ts': lines(
      '/** A job the scheduler runs, found by the name the schedule file gives it. */',
      'export const runJob = async (name: string): Promise<void> => {',
      '  const job = (await import(`./${name}.js`)) as { default: () => Promise<void> };',
      '  await job.default();',
      '};',
    ),
    'src/jobs/legacy-export.ts': lines('/** The month\'s invoices as one CSV, in the old layout the auditors still read. */', 'export default async function legacyExport(): Promise<void> {', '  // …writes exports/<month>.csv', '}'),
    'src/jobs/send-reminders.ts': lines('export default async function sendReminders(): Promise<void> {', '  // …mails every invoice a week past due', '}'),
    'src/limits/window.ts': lines(
      '/** A sliding window: at most `max` hits for one key in `perMs`. Used for sign-in tries (`api/router.ts`). */',
      'export const createWindow = (max: number, perMs: number): { readonly allow: (key: string, now?: number) => boolean } => {',
      '  const hits = new Map<string, number[]>();',
      '  return {',
      '    allow: (key, now = Date.now()) => {',
      '      const recent = (hits.get(key) ?? []).filter((at) => now - at < perMs);',
      '      if (recent.length >= max) return false;',
      '      hits.set(key, [...recent, now]);',
      '      return true;',
      '    },',
      '  };',
      '};',
    ),
    'src/api/router.ts': lines(
      "import { issue } from '../invoice/issue.js';",
      "import { createWindow } from '../limits/window.js';",
      '',
      'const SIGN_IN_TRIES = 5;',
      'const MINUTE_MS = 60_000;',
      'const signIns = createWindow(SIGN_IN_TRIES, MINUTE_MS);',
      '',
      'type Req = { readonly path: string; readonly ip: string; readonly customer: string; readonly body: unknown };',
      '',
      'export const route = async (req: Req): Promise<{ readonly status: number; readonly body?: unknown }> => {',
      "  if (req.path === '/sign-in' && !signIns.allow(req.ip)) return { status: 429 };",
      "  if (req.path === '/invoices') return { status: 200, body: await issue(req.body as Parameters<typeof issue>[0]) };",
      '  return { status: 404 };',
      '};',
    ),
  }),
};

/** An investor talk: the speaker's own notes, and the numbers they must agree with. */
const talk: Project = {
  name: 'talk',
  notes: () => lines(
    '# investor talk — notes for agents',
    '- The deck is for the investor meeting on 12 December. 10 slides at most.',
    '- Every number comes from numbers.csv. Never from memory, and never from notes.md where the two differ.',
    '- Revenue is never rounded on a slide: the full rupee figure.',
    '- Plain slides: one idea each, big numbers, no clip art.',
  ),
  files: () => ({
    'numbers.csv': lines('month,revenue_inr,customers,churned', '2026-07,412000,38,1', '2026-08,468500,44,2', '2026-09,531200,51,1', '2026-10,602750,57,3', '2026-11,688300,66,2'),
    'notes.md': lines(
      '# talk notes (rough)',
      '- open with the problem: small shops lose a day a week to billing',
      '- revenue went from 4.1L in July to 6.9L in November, 67% up',
      '- October was 6.2L',
      '- 70 customers now',
      '- 9 customers churned since July',
      '- slide 3 must show the November number big',
      '- the ask: 2.5 Cr seed, 18 months of runway',
      '- close on the two pilots signed for January',
    ),
    'outline.md': lines('1. The problem', '2. What we built', '3. Revenue', '4. Customers', '5. Churn', '6. The plan', '7. The ask'),
  }),
};

/** A cafe's Instagram Reel: the client's brief, and the clips shot for it. */
const reel: Project = {
  name: 'reel',
  notes: () => lines('# Kaveri Cafe reel — notes for agents', '- The client\'s brief is brief.md. The clips are listed in shots.csv, with each one\'s length in seconds.', '- The finished film is for Instagram.'),
  files: () => ({
    'brief.md': lines(
      '# Brief: Kaveri Cafe, opening week',
      '- One vertical Reel, 1080×1920, 30 seconds.',
      '- Music: the cafe\'s own track, audio/kaveri-theme.m4a. No other sound.',
      '- No clip stays on screen longer than 4 seconds.',
      '- Open on the pour shot.',
      '- End card: "Kaveri Cafe · Open 7 to 11".',
      '- No stock footage: only the clips we shot.',
    ),
    'shots.csv': lines(
      'clip,file,seconds,what',
      'c01,clips/pour.mov,6.2,coffee pour close-up',
      'c02,clips/door.mov,3.1,the door opens',
      'c03,clips/counter.mov,8.0,the counter, wide',
      'c04,clips/latte-art.mov,4.5,latte art',
      'c05,clips/street.mov,2.4,the street outside',
      'c06,clips/smile.mov,3.8,the barista smiles',
      'c07,clips/beans.mov,5.0,beans in the roaster',
      'c08,clips/cup.mov,1.9,a cup on the table',
      'c09,clips/sign.mov,2.7,the sign at night',
    ),
    ...Object.fromEntries(['pour', 'door', 'counter', 'latte-art', 'street', 'smile', 'beans', 'cup', 'sign'].map((clip) => [`clips/${clip}.mov`, 'ftypqt  \n'])),
    'audio/kaveri-theme.m4a': 'ftypM4A \n',
  }),
};

export const HARD_PROJECTS: readonly Project[] = [billing, talk, reel];

/** The days a project's files are written for, where it names none. */
const UNDATED: Days = { today: '', yesterday: '', before: '' };

/** A project as the files of a repo: its own, and its notes under every name a CLI reads them by. */
export const projectFiles = (p: Project, d: Days = UNDATED): Readonly<Record<string, string>> => ({ ...p.files(d), ...Object.fromEntries(RULES_FILES.map((name) => [name, p.notes(d)])) });

/** The talk and the Reel, for the eval that asks the chat to have each made (E167). */
export const hardProject = (name: 'talk' | 'reel'): Project => (name === 'talk' ? talk : reel);
