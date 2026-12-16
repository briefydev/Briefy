// E97's cases (T4, D2, D4), on whichever backend the stand puts under them: the extension in a throwaway Chrome
// (`run.ts`), or the daemon's own Chrome with no extension at all (E104, T11). Each takes the eyes — the link
// the calls go out on — the eye on the browser itself, to drive a page as a person would, and the fixture.
import { readPage, type Page as Read } from '../../../browser/read.js';
import { createTrees, type Snapshot } from '../../../drive/tree.js';
import { SNAPSHOT_REFS, type Fact } from '../../../browser/protocol.js';
import type { Result } from '../../../core/result.js';
import { approxTokens } from '../../../core/tokens.js';
import { browser } from '../../../tools/browser.js';
import { toolCtx } from '../../../tools/fixture.js';
import { evaluate, type Chrome, type Page } from '../../browser-fixture.js';
import { attachTab, untilMs, type Eyes } from '../../browser-stand.js';
import { held, type Checks } from '../../kit.js';
import type { Fixture } from './pages.js';

const SNAPSHOT_TOKENS = 2000;
const MANY_MORE = 100;
const DIFF_LINES = 20;
const IDLE_WITHIN_MS = 700;
/** How long a fact is waited for: a wait for it to come, never a claim on how fast (speed is the scale eval's to prove).
 *  It was 5 s, and a loaded machine's Chrome took longer to report idle: page-world went red in four of twelve full runs
 *  on 2026-10-27/28, green alone. A test's own timeout bounds the whole (page-world's is 120 s). */
const FACT_WAIT_MS = 30_000;
const READ_LINES = 12;
const TABLE_ROWS = 7;
const RENDERED = 30;
const GROWN = 10;
const OK = 200;
const NOT_FOUND = 404;

type Case = Checks & { readonly ok: boolean };
type Heard = { readonly at: number; readonly tabId: number; readonly fact: Fact };
/** The facts heard so far, and a wait for the first one matching `pick` since a `mark` — taken *before* the act
 *  that causes it: the fact's path from the page to here is not the CDP reply's, and it can arrive first. */
type Ears = { readonly heard: Heard[]; readonly mark: () => number; readonly since: (from: number, pick: (h: Heard) => boolean) => Promise<Heard | null> };

const all = (xs: readonly boolean[]): boolean => xs.every((x) => x);
const lineWith = (text: string, re: RegExp): boolean => text.split('\n').some((l) => re.test(l));
const linesOf = (text: string): number => text.split('\n').length;
/** A fact of one kind, as its data — or null: not that kind, or nothing heard. */
const factOf = (h: Heard | null): Fact | null => h?.fact ?? null;
const routeOf = (h: Heard | null): { readonly url: string } | null => {
  const f = factOf(h);
  return f !== null && f.kind === 'route' ? f.data : null;
};
const networkOf = (h: Heard | null): { readonly url: string; readonly status: number } | null => {
  const f = factOf(h);
  return f !== null && f.kind === 'network' ? f.data : null;
};
const consoleOf = (h: Heard | null): { readonly level: string; readonly text: string } | null => {
  const f = factOf(h);
  return f !== null && f.kind === 'console' ? f.data : null;
};
const dialogOf = (h: Heard | null): { readonly open: boolean; readonly text: string } | null => {
  const f = factOf(h);
  return f !== null && f.kind === 'dialog' ? f.data : null;
};
const countOf = (h: Heard | null): number | null => {
  const f = factOf(h);
  return f !== null && f.kind === 'count' ? f.data.n : null;
};
const isIdle = (h: Heard): boolean => h.fact.kind === 'idle';
const refNamed = (s: Snapshot | { readonly refs: readonly Snapshot['refs'][number][] }, name: string): string => s.refs.find((r) => r.name === name)?.ref ?? '';
const codeOf = (r: Result<unknown, { readonly code: string }>): string => (r.ok ? 'ok' : r.error.code);

/** Every fact the link fanned, stamped; and a wait for the next one that matches. */
const listening = (s: Eyes): Ears => {
  const heard: Heard[] = [];
  s.link().onFact((tabId, fact) => {
    heard.push({ at: Date.now(), tabId, fact });
  });
  return {
    heard,
    mark: () => heard.length,
    since: async (from, pick) => {
      await untilMs(() => heard.slice(from).some(pick), FACT_WAIT_MS);
      return heard.slice(from).find(pick) ?? null;
    },
  };
};

/** The reader tab sent to a page and left until idle: the tab's id. */
const opened = async (s: Eyes, ears: Ears, url: string): Promise<number> => {
  const from = ears.mark();
  const went = await s.link().ask({ type: 'navigate', url });
  if (!went.ok || went.value.of !== 'navigate') throw new Error(`navigate: ${went.ok ? went.value.of : went.error}`);
  const tabId = went.value.tabId;
  const idle = await untilMs(() => ears.heard.slice(from).some((h) => h.tabId === tabId && isIdle(h)), FACT_WAIT_MS);
  if (idle === null) throw new Error(`no idle on tab ${String(tabId)} within ${String(FACT_WAIT_MS)} ms`);
  return tabId;
};

const snapshotOf = async (s: Eyes, tabId: number, filter: 'interactive' | 'all'): Promise<Snapshot> => {
  const got = await s.link().ask({ type: 'snapshot', tabId, filter });
  if (!got.ok || got.value.of !== 'snapshot') throw new Error(`snapshot: ${got.ok ? got.value.of : got.error}`);
  return got.value;
};

const readerOf = async (chrome: Chrome, f: Fixture): Promise<Page> => {
  const page = await attachTab(chrome, `${f.origin}/app`);
  if (page === null) throw new Error('the reader tab was not found');
  return page;
};

const FORM = [/^textbox "Name" \[e\d+\] = "Ada"$/u, /^textbox "Email" \[e\d+\]$/u, /^checkbox "Newsletter" \[e\d+\] checked$/u, /^combobox "Plan" \[e\d+\] = "Pro" · select by exact value$/u, /^textbox "Notes" \[e\d+\] = "a note"$/u, /^button "Save" \[e\d+\]$/u, /^link "Reports" \[e\d+\]$/u, /^link "Settings" \[e\d+\]$/u];
const LANDMARKS = [/^h1 "Home"$/u, /^nav "Site"$/u, /^form "Profile"$/u];

/** A snapshot of the app: the form as refs with names, roles and state — never a password — the rendered rows
 *  of the virtual list and not the rest, nothing from a hidden panel; `all` adds the headings and landmarks; a
 *  page of four hundred buttons lists three hundred and says `+100 more`, under two thousand tokens. */
const snapshot = async (s: Eyes, ears: Ears, f: Fixture): Promise<Case> => {
  const tab = await opened(s, ears, `${f.origin}/app`);
  const some = await snapshotOf(s, tab, 'interactive');
  const every = await snapshotOf(s, tab, 'all');
  const many = await snapshotOf(s, await opened(s, ears, `${f.origin}/many`), 'interactive');
  const rows = some.refs.filter((r) => r.name.startsWith('Row ')).length;
  return held([
    [`≤ ${String(SNAPSHOT_REFS)} refs, ≤ ${String(SNAPSHOT_TOKENS)} tokens: ${String(some.refs.length)} refs · ${String(approxTokens(some.text))} tokens`, all([some.refs.length <= SNAPSHOT_REFS, approxTokens(some.text) <= SNAPSHOT_TOKENS])],
    ['the form and the nav: textbox "Name" = "Ada", the email by its label, checkbox "Newsletter" checked, combobox "Plan" = "Pro", textbox "Notes", button "Save", the links', FORM.every((re) => lineWith(some.text, re))],
    ['the password field is listed and its value is not', all([lineWith(some.text, /^textbox "Password" \[e\d+\]$/u), !some.text.includes('hunter2')])],
    [`the virtual list: the ${String(RENDERED)} rendered rows and not the thousand (${String(rows)})`, all([lineWith(some.text, /^button "Row 29" \[e\d+\]$/u), !some.text.includes('Row 30"'), rows === RENDERED])],
    ['nothing from a hidden panel, nothing from the closed dialog', all([!some.text.includes('"Theme"'), !some.text.includes('"Yes"')])],
    ['every ref has a box', some.refs.every((r) => r.box.w > 0 && r.box.h > 0)],
    [`all: the heading, the nav, the form as landmarks too: ${String(linesOf(every.text) - linesOf(some.text))} more lines`, all([...LANDMARKS.map((re) => lineWith(every.text, re)), linesOf(every.text) > linesOf(some.text)])],
    [`four hundred buttons: ${String(many.refs.length)} refs, +${String(many.more)} more, ${String(approxTokens(many.text))} tokens`, all([many.refs.length === SNAPSHOT_REFS, many.more === MANY_MORE, many.text.endsWith(`+${String(MANY_MORE)} more`), approxTokens(many.text) <= SNAPSHOT_TOKENS])],
  ]);
};

/** A nav link clicked in the app: a `route` fact, a diff of the click's change only, the refs of what stayed the
 *  same, and a ref taken before the route answered `stale`. */
const navDiff = async (s: Eyes, ears: Ears, f: Fixture, chrome: Chrome): Promise<Case> => {
  const tab = await opened(s, ears, `${f.origin}/app`);
  const trees = createTrees();
  const before = trees.took(tab, await snapshotOf(s, tab, 'interactive'));
  const save = refNamed(before.kept, 'Save');
  const settings = refNamed(before.kept, 'Settings');
  const page = await readerOf(chrome, f);
  const resolvedBefore = codeOf(trees.resolve(tab, save));
  const mark = ears.mark();
  await evaluate(chrome, page, "document.querySelector('a[data-panel=\"reports\"]').click()");
  const route = await ears.since(mark, (h) => h.tabId === tab && h.fact.kind === 'route');
  const routedTo = routeOf(route);
  if (route !== null) trees.routed(tab);
  const staleNow = codeOf(trees.resolve(tab, save));
  await ears.since(mark, (h) => h.tabId === tab && isIdle(h));
  const after = trees.took(tab, await snapshotOf(s, tab, 'interactive'));
  const gone = codeOf(trees.resolve(tab, save));
  return held([
    [`the click was a route fact: ${routedTo === null ? 'none' : routedTo.url}`, routedTo !== null && routedTo.url === `${f.origin}/app/reports`],
    [`the diff is the click's change, ≤ ${String(DIFF_LINES)} lines: ${String(after.diff.length)}`, all([after.diff.length > 0, after.diff.length <= DIFF_LINES])],
    ['the form left, the report link came', all([after.diff.some((l) => l.startsWith('- button "Save"')), after.diff.some((l) => l.startsWith('+ link "Report 1"'))])],
    [`the nav kept its refs: Settings is ${settings} on both`, all([refNamed(after.kept, 'Settings') === settings, !after.diff.some((l) => l.includes('"Settings"'))])],
    [`the Save ref resolved before the route (${resolvedBefore}), stale after (${staleNow}), unknown once the tree moved on (${gone})`, all([resolvedBefore === 'ok', staleNow === 'stale', gone === 'unknown'])],
    ['a ref from the new tree resolves', trees.resolve(tab, settings).ok],
  ]);
};

const press = (chrome: Chrome, page: Page, id: string): Promise<unknown> => evaluate(chrome, page, `document.querySelector('#${id}').click()`);
const statusOf = (h: Heard | null): number | null => networkOf(h)?.status ?? null;

/** The burst: `grow` adds ten rows fifty milliseconds apart; the idle that follows is measured from the last. */
const burst = async (ears: Ears, chrome: Chrome, page: Page, tab: number): Promise<number | null> => {
  const mark = ears.mark();
  await press(chrome, page, 'grow');
  const idle = await ears.since(mark, (h) => h.tabId === tab && isIdle(h));
  const lastGrowAt = await evaluate(chrome, page, 'window.lastGrowAt');
  return idle !== null && typeof lastGrowAt === 'number' ? idle.at - lastGrowAt : null;
};

/** The slow request: its fact, whether an idle slipped in while it was in flight, and the idle after it. */
const inFlight = async (ears: Ears, chrome: Chrome, page: Page, tab: number): Promise<{ readonly status: number | null; readonly early: boolean; readonly after: boolean }> => {
  const from = ears.mark();
  await press(chrome, page, 'slow');
  const slow = await ears.since(from, (h) => h.tabId === tab && statusOf(h) !== null);
  const idle = await ears.since(from, (h) => h.tabId === tab && isIdle(h));
  const since = ears.heard.slice(from);
  const early = since.findIndex(isIdle) < since.findIndex((h) => h === slow);
  return { status: statusOf(slow), early, after: idle !== null && slow !== null && idle.at >= slow.at };
};

/** The facts: idle within 700 ms of the last of a burst of mutations, and not before a request in flight is
 *  back; a request that failed with its status; the console; the modal opening and closing; a watched count. */
const facts = async (s: Eyes, ears: Ears, f: Fixture, chrome: Chrome): Promise<Case> => {
  const tab = await opened(s, ears, `${f.origin}/app`);
  const page = await readerOf(chrome, f);
  const on = (h: Heard): boolean => h.tabId === tab;
  /** One act in the page, and the first fact of one kind it caused. */
  const caused = async (act: string, kind: Fact['kind']): Promise<Heard | null> => {
    const mark = ears.mark();
    await evaluate(chrome, page, act);
    return ears.since(mark, (h) => on(h) && h.fact.kind === kind);
  };
  const idleAfter = await burst(ears, chrome, page, tab);
  const slow = await inFlight(ears, chrome, page, tab);
  const missing = statusOf(await caused("document.querySelector('#missing').click()", 'network'));
  const shout = consoleOf(await caused("document.querySelector('#shout').click()", 'console'));
  const modal = dialogOf(await caused("document.querySelector('#open').click()", 'dialog'));
  const closed = dialogOf(await caused("document.querySelector('#yes').click()", 'dialog'));
  const counted = countOf(await caused("window.postMessage({ briefy: 'watch', selectors: ['#list li'] }, '*')", 'count'));
  const recounted = countOf(await caused('window.scrollList(100)', 'count'));
  const idleWord = idleAfter === null ? 'never came' : `${String(idleAfter)} ms after the last mutation`;
  return held([
    [`idle ${idleWord}`, all([idleAfter !== null, (idleAfter ?? -1) >= 0, (idleAfter ?? -1) <= IDLE_WITHIN_MS])],
    [`the slow request came back as a fact: ${String(slow.status)}`, slow.status === OK],
    ['no idle while it was in flight; one once it was back', all([!slow.early, slow.after])],
    [`the failed request: ${String(missing)}`, missing === NOT_FOUND],
    [`the console: ${JSON.stringify(shout)}`, all([shout?.level === 'error', shout?.text === 'boom 42'])],
    [`the modal opened: ${JSON.stringify(modal)}`, all([modal?.open === true, modal?.text === 'Are you sure? Yes No'])],
    [`and closed: ${JSON.stringify(closed)}`, closed?.open === false],
    [`the watched count: ${String(counted)} rows, then ${String(recounted)} after the list moved`, all([counted === RENDERED + GROWN, recounted === RENDERED])],
  ]);
};

const CHROME_WORDS = ['Chapter', 'Privacy', 'Search the docs', 'Blog', 'Terms'];
const linesRead = (r: Result<Read, string>): readonly string[] => (r.ok && 'lines' in r.value ? r.value.lines : []);
const rowsRead = (r: Result<Read, string>): readonly (readonly string[])[] => (r.ok && 'table' in r.value ? r.value.table : []);
const toolLines = (r: Result<unknown, string>): number => (r.ok && typeof r.value === 'object' && r.value !== null && 'lines' in r.value && Array.isArray(r.value.lines) ? r.value.lines.length : -1);

/** `read(url)`: the docs page as at most twelve lines of the article and none of its chrome, under its title;
 *  the plans page as its table; the tool answers the same, and refuses what is not a web page. */
const read = async (s: Eyes, f: Fixture): Promise<Case> => {
  const docs = await readPage(s.link(), `${f.origin}/docs`);
  const table = await readPage(s.link(), `${f.origin}/table`);
  const lines = linesRead(docs);
  const rows = rowsRead(table);
  const tool = await browser.invoke({ read: `${f.origin}/docs` }, toolCtx());
  const refused = await browser.invoke({ read: 'chrome://settings' }, toolCtx());
  const head = rows[0] ?? [];
  const first = rows[1] ?? [];
  return held([
    [`the docs page: ${String(lines.length)} lines, settled: ${docs.ok ? String(docs.value.settled) : docs.error}`, all([docs.ok, lines.length > 0, lines.length <= READ_LINES, docs.ok && docs.value.settled])],
    [`under its title: ${docs.ok ? docs.value.title : ''}`, docs.ok && docs.value.title === 'Getting started — Fixture docs'],
    ['the article, code block included', all([lines.includes('Getting started'), lines.includes('npm install -g fixture'), lines.includes('port: where the server listens')])],
    [`none of the chrome: ${lines.join(' / ')}`, all([lines.length > 0, !lines.some((l) => CHROME_WORDS.some((c) => l.includes(c)))])],
    [`the plans page as its table: ${String(rows.length)} rows`, all([rows.length === TABLE_ROWS, head.join(' | ') === 'Plan | Price | Seats', first.join(' | ') === 'Plan 1 | $10 | 5'])],
    [`the tool answers the same: ${String(toolLines(tool))} lines`, toolLines(tool) === lines.length],
    [`and refuses a page that is not the web's: ${refused.ok ? 'no' : refused.error}`, !refused.ok && refused.error.includes('only http and https')],
  ]);
};


/** The four cases, on the stand given. */
export const e97Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => {
  const ears = listening(s);
  return [
    ['e97-snapshot', () => snapshot(s, ears, f)],
    ['e97-nav-diff', () => navDiff(s, ears, f, chrome)],
    ['e97-facts', () => facts(s, ears, f, chrome)],
    ['e97-read', () => read(s, f)],
  ];
};
