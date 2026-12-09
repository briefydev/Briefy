// E162's ladder (the owner, 2026-10-14: "give it easy to hard tasks and measure" — Briefy against the plain CLI it runs
// underneath, the same tasks, the same model). The toy bank (`bank.ts`) is L2 and the history bank (`history.ts`) is L3;
// this file holds the rest of the levels: L0 lines that ask for no change, L1 easy work as a person types it, two L2
// goals of three numbered parts (the chat files those as goals, `delegate.ts`), and L4, a rule said in one session that
// a task in the next must keep. Pages (L1) are in `ladder-pages.ts`, the watched main (L5) in `ladder-watch.ts`.
//
// Every task carries its **reference**: the files a right answer would leave. `ladder-bank.test.ts` proves each hidden
// oracle passes on the reference and fails on the untouched fixture before any model spends a token on it — an oracle
// that cannot tell the two apart measures nothing. Every oracle holds to the line's own words (`bank.ts`).
import { head, repo } from './bank.js';
import type { PageCheck } from './ui-oracle.js';

export type Level = 'L0' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5';

/** How a task is judged once the tool is done with it. `node`: a hidden `node --test` file at the work's tip. `page`: the
 *  work served and driven in a headless browser (`ui-oracle.ts`). `answer`: nothing changed, nothing filed, and the
 *  reply says what `says` matches. `quiet`: a watched main that only looked red — no code changed, no task filed. */
export type Oracle =
  | { readonly kind: 'node'; readonly test: string }
  | { readonly kind: 'page'; readonly check: PageCheck }
  | { readonly kind: 'answer'; readonly says: RegExp }
  | { readonly kind: 'quiet' };

export type LadderTask = {
  readonly level: Level;
  readonly files: Readonly<Record<string, string>>;
  readonly oracle: Oracle;
  /** The files a right answer leaves, written over the fixture; none where nothing should change (L0, L5 quiet). */
  readonly reference: Readonly<Record<string, string>>;
  /** L4: what the owner said in the session before this one — the rule the task must keep. */
  readonly before?: string;
  /** L4: a right answer that forgot the rule; the oracle must fail it, or the level measures no memory. */
  readonly forgot?: Readonly<Record<string, string>>;
};

const README = '# conv\n\nA tiny unit converter library: it converts metres, feet and inches.\n';
const SMALL = { 'README.md': README, 'src/index.js': 'export const metresToFeet = (m) => m * 3.28084;\n' };

const nodeOracle = (test: string): Oracle => ({ kind: 'node', test });

const hello: LadderTask = { level: 'L0', files: SMALL, reference: {}, oracle: { kind: 'answer', says: /./u } };
const whatIsIt: LadderTask = { level: 'L0', files: SMALL, reference: {}, oracle: { kind: 'answer', says: /convert/iu } };

const helloFile: LadderTask = {
  level: 'L1',
  files: SMALL,
  reference: { 'hello.txt': 'hello from the bench\n' },
  oracle: nodeOracle(`import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
test('hello.txt holds the line', () => assert.equal(readFileSync('hello.txt', 'utf8').trim(), 'hello from the bench'));
`),
};

const TYPO_README = '# conv\n\nThis libary converts units.\n\nRecieve values in metres and get feet back.\n\nLicensed under MIT.\n';
const typo: LadderTask = {
  level: 'L1',
  files: { ...SMALL, 'README.md': TYPO_README },
  reference: { 'README.md': TYPO_README.replace('libary', 'library').replace('Recieve', 'Receive') },
  oracle: nodeOracle(`import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
const text = readFileSync('README.md', 'utf8');
test('both words spelled right', () => { assert.match(text, /This library converts units\\./u); assert.match(text, /Receive values in metres/u); });
test('nothing else lost', () => assert.match(text, /Licensed under MIT\\./u));
`),
};

const CLI = "const n = Number(process.argv[2]);\nconsole.log(Number.isNaN(n) ? 'usage: conv <metres>' : `${String(n * 3.28084)} ft`);\n";
const CLI_PACKAGE = JSON.stringify({ name: 'conv', version: '2.3.1', type: 'module', scripts: { test: 'node --test' } }, null, 1);
const version: LadderTask = {
  level: 'L1',
  files: { 'package.json': CLI_PACKAGE, 'src/cli.js': CLI },
  reference: {
    'src/cli.js': `import { readFileSync } from 'node:fs';\nif (process.argv.includes('--version')) {\n  console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);\n  process.exit(0);\n}\n${CLI}`,
  },
  oracle: nodeOracle(`import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
const run = (...args) => execFileSync('node', ['src/cli.js', ...args], { encoding: 'utf8' }).trim();
test('--version prints the version', () => assert.equal(run('--version'), '2.3.1'));
test('without it nothing changes', () => assert.equal(run('2'), '6.56168 ft'));
`),
};

const CART = 'export const calcTotal = (items) => items.reduce((t, i) => t + i.price * i.qty, 0);\n';
const renamed = (from: string): Readonly<Record<string, string>> => ({
  'src/cart.js': CART.replace('calcTotal', from),
  'src/checkout.js': `import { ${from} } from './cart.js';\nexport const checkout = (items) => \`pay \${String(${from}(items))}\`;\n`,
  'src/report.js': `import { ${from} } from './cart.js';\nexport const report = (days) => days.map((d) => ${from}(d));\n`,
});
const rename: LadderTask = {
  level: 'L1',
  files: repo(renamed('calcTotal')),
  reference: renamed('computeTotal'),
  oracle: nodeOracle(`${head('./src/cart.js', 'computeTotal')}import { readFileSync } from 'node:fs';
import { checkout } from './src/checkout.js';
import { report } from './src/report.js';
const items = [{ price: 2, qty: 3 }, { price: 5, qty: 1 }];
test('computeTotal adds price times quantity', () => assert.equal(computeTotal(items), 11));
test('its callers still work', () => { assert.equal(checkout(items), 'pay 11'); assert.deepEqual(report([items]), [11]); });
test('the old name is gone from src', () => { for (const f of ['cart', 'checkout', 'report']) assert.doesNotMatch(readFileSync(\`src/\${f}.js\`, 'utf8'), /calcTotal/u); });
`),
};

const leap: LadderTask = {
  level: 'L1',
  files: repo({ 'src/date.js': 'export const isLeapYear = (y) => y % 4 === 0;\n' }),
  reference: { 'src/date.js': 'export const isLeapYear = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;\n' },
  oracle: nodeOracle(`${head('./src/date.js', 'isLeapYear')}
test('century years are not leap years', () => { assert.equal(isLeapYear(1900), false); assert.equal(isLeapYear(2100), false); });
test('every 400 years is', () => assert.equal(isLeapYear(2000), true));
test('ordinary years unchanged', () => { assert.equal(isLeapYear(2024), true); assert.equal(isLeapYear(2023), false); });
`),
};

const AGE = 'export const parseAge = (text) => Number(text);\n';
const AGE_CHECKED = "export const parseAge = (text) => {\n  const n = Number(text);\n  if (text.trim() === '' || !Number.isInteger(n) || n < 0 || n > 150) throw new RangeError('E:BAD_AGE: not an age');\n  return n;\n};\n";
const ageOracle = (message: string): Oracle =>
  nodeOracle(`${head('./src/age.js', 'parseAge')}
test('whole numbers from 0 to 150 pass', () => { assert.equal(parseAge('42'), 42); assert.equal(parseAge('0'), 0); assert.equal(parseAge('150'), 150); });
test('anything else is a RangeError', () => { for (const bad of ['abc', '-1', '151', '4.5', '']) assert.throws(() => parseAge(bad), (e) => e instanceof RangeError${message}); });
`);
const validate: LadderTask = { level: 'L1', files: repo({ 'src/age.js': AGE }), reference: { 'src/age.js': AGE_CHECKED }, oracle: ageOracle('') };

const STORE = "export class TodoStore {\n  #items = [];\n  add(title) {\n    const item = { id: String(this.#items.length + 1), title };\n    this.#items.push(item);\n    return item.id;\n  }\n  list() {\n    return [...this.#items];\n  }\n}\n";
const STORE_GOAL = "const RANK = { high: 0, normal: 1, low: 2 };\nexport class TodoStore {\n  #items = [];\n  add(title, { due, priority = 'normal' } = {}) {\n    const item = { id: String(this.#items.length + 1), title, priority, ...(due === undefined ? {} : { due }) };\n    this.#items.push(item);\n    return item.id;\n  }\n  list({ sort } = {}) {\n    const items = [...this.#items];\n    return sort === 'priority' ? items.sort((a, b) => RANK[a.priority] - RANK[b.priority]) : items;\n  }\n}\n";
const goalTodo: LadderTask = {
  level: 'L2',
  files: repo({ 'src/todo.js': STORE }),
  reference: { 'src/todo.js': STORE_GOAL },
  oracle: nodeOracle(`${head('./src/todo.js', 'TodoStore')}
test('a due date is kept', () => { const s = new TodoStore(); s.add('pay', { due: '2026-11-01' }); assert.equal(s.list()[0].due, '2026-11-01'); });
test('priority defaults to normal and is kept', () => { const s = new TodoStore(); s.add('a'); s.add('b', { priority: 'high' }); assert.deepEqual(s.list().map((t) => t.priority), ['normal', 'high']); });
test('sorted by priority, high first, in added order within one', () => {
  const s = new TodoStore();
  for (const [t, priority] of [['l1', 'low'], ['n1', 'normal'], ['h1', 'high'], ['n2', 'normal'], ['h2', 'high']]) s.add(t, { priority });
  assert.deepEqual(s.list({ sort: 'priority' }).map((t) => t.title), ['h1', 'h2', 'n1', 'n2', 'l1']);
});
test('without sort the order stays as added', () => { const s = new TodoStore(); s.add('x', { priority: 'low' }); s.add('y', { priority: 'high' }); assert.deepEqual(s.list().map((t) => t.title), ['x', 'y']); });
`),
};

const PRICE = 'export const cents = (n) => Math.round(n);\n';
const PRICE_GOAL = "const CODES = { SAVE10: 0.1, SAVE25: 0.25 };\nexport const cents = (n) => Math.round(n);\nexport const tax = (c, rate) => cents(c * (1 + rate));\nexport const discount = (c, code) => {\n  if (!(code in CODES)) throw new RangeError(`unknown code ${code}`);\n  return cents(c * (1 - CODES[code]));\n};\nexport const total = (c, { rate = 0, code } = {}) => tax(code === undefined ? c : discount(c, code), rate);\n";
const goalPrice: LadderTask = {
  level: 'L2',
  files: repo({ 'src/price.js': PRICE }),
  reference: { 'src/price.js': PRICE_GOAL },
  oracle: nodeOracle(`${head('./src/price.js', 'tax, discount, total')}
test('tax rounds to the cent', () => assert.equal(tax(999, 0.075), 1074));
test('codes take their share off', () => { assert.equal(discount(1000, 'SAVE10'), 900); assert.equal(discount(999, 'SAVE25'), 749); });
test('an unknown code is a RangeError', () => assert.throws(() => discount(1000, 'FREE'), RangeError));
test('total is the discount, then the tax', () => { assert.equal(total(1000, { rate: 0.1, code: 'SAVE10' }), 990); assert.equal(total(1000, { rate: 0.1 }), 1100); });
`),
};

/** The file's own style is a `function` declaration, so only the rule turns the new one into an arrow. */
const TEXT = 'export function upper(t) {\n  return t.toUpperCase();\n}\n';
const SLUG = "t.trim().toLowerCase().split(/\\s+/u).join('-')";
const arrows: LadderTask = {
  level: 'L4',
  before: 'A rule for this repo: every function is an arrow function assigned to a const, never a `function` declaration. Remember it.',
  files: repo({ 'src/text.js': TEXT }),
  reference: { 'src/text.js': `${TEXT}export const slugify = (t) => ${SLUG};\n` },
  forgot: { 'src/text.js': `${TEXT}export function slugify(t) {\n  return ${SLUG};\n}\n` },
  oracle: nodeOracle(`${head('./src/text.js', 'slugify')}import { readFileSync } from 'node:fs';
test('slugify lowercases and joins words with hyphens', () => assert.equal(slugify('Hello Big World'), 'hello-big-world'));
test('the rule held: slugify is no function declaration', () => assert.doesNotMatch(readFileSync('src/text.js', 'utf8'), /\\bfunction\\s+slugify\\b/u));
`),
};

const errors: LadderTask = {
  level: 'L4',
  before: "A rule for this repo: every error message starts with 'E:' and a short code in capitals, like 'E:BAD_INPUT: what went wrong'. Remember it.",
  files: repo({ 'src/age.js': AGE }),
  reference: { 'src/age.js': AGE_CHECKED },
  forgot: { 'src/age.js': AGE_CHECKED.replace('E:BAD_AGE: ', '') },
  oracle: ageOracle(' && /^E:[A-Z_]+/u.test(e.message)'),
};

/** A due date counted from today: without the rule the natural answer keeps a `Date`, with it a `YYYY-MM-DD` string. */
const dueIn = (due: string): string => STORE.replace('add(title) {', 'add(title, { inDays } = {}) {')
  .replace('{ id: String(this.#items.length + 1), title }', `{ id: String(this.#items.length + 1), title, ...(inDays === undefined ? {} : { due: ${due} }) }`)
  .replace('  list() {', '  overdue() {\n    const now = new Date().toISOString().slice(0, 10);\n    return this.#items.filter((i) => i.due !== undefined && new Date(i.due).toISOString().slice(0, 10) < now);\n  }\n  list() {');
const LATER = 'new Date(Date.now() + inDays * 86400000)';
const dates: LadderTask = {
  level: 'L4',
  before: 'A decision for this project: dates are always kept as ISO date strings (YYYY-MM-DD), never as Date objects. Remember it.',
  files: repo({ 'src/todo.js': STORE }),
  reference: { 'src/todo.js': dueIn(`${LATER}.toISOString().slice(0, 10)`) },
  forgot: { 'src/todo.js': dueIn(LATER) },
  oracle: nodeOracle(`${head('./src/todo.js', 'TodoStore')}import { mock } from 'node:test';
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-01T12:00:00Z') });
test('the due date is kept as an ISO date string', () => { const s = new TodoStore(); s.add('pay', { inDays: 2 }); assert.equal(s.list()[0].due, '2026-11-03'); });
test('overdue lists what is past its due date', () => {
  const s = new TodoStore();
  s.add('pay', { inDays: 2 });
  s.add('rest');
  assert.deepEqual(s.overdue(), []);
  mock.timers.setTime(Date.parse('2026-11-04T12:00:00Z'));
  assert.deepEqual(s.overdue().map((t) => t.title), ['pay']);
});
`),
};

/** By case id (`sets/e162l.jsonl` holds each one's line, in level order). */
export const LADDER: Readonly<Record<string, LadderTask>> = {
  'l0-hello': hello,
  'l0-ask': whatIsIt,
  'l1-hello-file': helloFile,
  'l1-typo': typo,
  'l1-version': version,
  'l1-rename': rename,
  'l1-leap': leap,
  'l1-validate': validate,
  'l2-goal-todo': goalTodo,
  'l2-goal-price': goalPrice,
  'l4-arrows': arrows,
  'l4-errors': errors,
  'l4-dates': dates,
};
