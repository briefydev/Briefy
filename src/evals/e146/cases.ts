// E146's cases (2026-09-24, "still a lot of problems in the browser"): what the owner's LinkedIn session showed,
// each on the real extension. The words under `display: contents` are read (the feed came back empty); a tab of
// Briefy's that nobody can see is woken while it is read — the list that draws on view is drawn — and let go
// after, the debugger's bar with it; a goal that names no site goes on where its caller's tab was left, and says
// the URL it ended on ("report the URL of this page" had answered "say where to start").
import { readPage } from '../../browser/read.js';
import type { Fixture } from '../app-fixture.js';
import { goalRig, inWorker, untilMs, type Eyes } from '../browser-stand.js';
import type { Chrome } from '../browser-fixture.js';
import { all, asOutcome, held, type Checks } from '../kit.js';
import { FEATURED, POSTS } from './pages.js';

type Case = Checks & { readonly ok: boolean };
/** A woken tab sleeps a burst after the last call (`extension/awake.ts`, 15 s): the let-go is waited for this long. */
const SLEEP_WITHIN_MS = 20_000;

/** The words of a page as a caller reads it, one string. */
const linesOf = async (s: Eyes, url: string, caller: string): Promise<string> => {
  const page = await readPage(s.link(), url, { caller });
  return page.ok && 'lines' in page.value ? page.value.lines.join('\n') : page.ok ? '' : page.error;
};

/** The words a feed wraps in `display: contents` are read — LinkedIn's feed read as no lines at all. */
const wrapped = async (s: Eyes, f: Fixture): Promise<Case> => {
  const text = await linesOf(s, `${f.origin}/contents`, 'e146-words');
  return held(POSTS.map((p) => [`"${p}" is read: ${text.replaceAll('\n', ' / ')}`, text.includes(p)]));
};

/** A hidden tab of Briefy's is woken to be read, and let go after. It is hidden the way it is in the user's
 *  Chrome — another tab in front of it in its window — so it draws no frame until it is woken. */
const hiddenWoken = async (s: Eyes, chrome: Chrome, f: Fixture): Promise<Case> => {
  const caller = 'e146-hidden';
  // Its own URL, so the tab found is this caller's and no other case's.
  const first = `${f.origin}/contents?for=${caller}`;
  await linesOf(s, first, caller);
  const hide = `chrome.tabs.query({}).then(async (ts) => { const t = ts.find((x) => x.url === ${JSON.stringify(first)}); if (t === undefined) return -1; await chrome.tabs.create({ windowId: t.windowId, url: 'about:blank', active: true }); return t.id; })`;
  const tabId = await inWorker(chrome, hide);
  const id = typeof tabId === 'number' ? tabId : -1;
  // In the background of its window — which hides a tab — and awake anyway, the wake lingering from the first read.
  const state = await inWorker(chrome, `chrome.tabs.get(${String(id)}).then((t) => t.active ? 'in front' : 'in the background')`);
  const text = await linesOf(s, `${f.origin}/lazy`, caller);
  const where = await inWorker(chrome, `chrome.tabs.get(${String(id)}).then((t) => t.url)`);
  const awake = await inWorker(chrome, `chrome.debugger.getTargets().then((ts) => ts.some((t) => t.tabId === ${String(id)} && t.attached))`);
  const sleptIn = await untilMs(async () => (await inWorker(chrome, `chrome.debugger.getTargets().then((ts) => ts.some((t) => t.tabId === ${String(id)} && t.attached))`)) === false, SLEEP_WITHIN_MS);
  return held([
    [`Briefy's tab is behind another in its window: ${String(state)}`, state === 'in the background'],
    [`the read ran in that hidden tab: ${String(where)}`, where === `${f.origin}/lazy`],
    [`the list that draws on view was read: ${text.replaceAll('\n', ' / ')}`, all([text.includes(FEATURED), text.includes('https://devshow.example')])],
    [`the tab stays awake for the burst, then the debugger lets go: held ${String(awake)}, let go after ${sleptIn === null ? 'never' : `${String(sleptIn)} ms`}`, awake === true && sleptIn !== null],
  ]);
};

/** A goal with no URL goes on where the caller's tab was left, and its outcome says the URL it ended on. */
const goesOn = async (s: Eyes, f: Fixture): Promise<Case> => {
  const r = goalRig(s, { caller: 'e146-goes-on', plan: () => ({ steps: [{ step: 'expect', fact: 'text', value: POSTS[0] }] }) });
  const read = await r.goals.read(`${f.origin}/contents`);
  const done = asOutcome(await r.goals.do('report the exact URL of this page'));
  const went = r.calls.filter((c) => c.type === 'navigate').map((c) => ('url' in c ? c.url : ''));
  return held([
    [`the read landed: ${read.ok ? read.value.url : read.error}`, read.ok],
    [`the goal ran with no URL given: ${done.line}`, done.done],
    [`…on the page the tab was left on: ${went.join(', ')}`, went.at(-1) === `${f.origin}/contents`],
    [`…and says the URL it ended on: ${done.at ?? '(none)'}`, done.at === `${f.origin}/contents`],
  ]);
};

export const e146Cases = (s: Eyes, chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e146-display-contents', () => wrapped(s, f)],
  ['e146-hidden-woken', () => hiddenWoken(s, chrome, f)],
  ['e146-goes-on', () => goesOn(s, f)],
];
