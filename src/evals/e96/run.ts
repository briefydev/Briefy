// E96 — the paired browser (T3, T33, D1): the daemon and a real Chrome hold a paired, self-healing connection, and
// the cockpit says `browser · connected · N tabs`. Gated on the real extension in a throwaway Chrome, paired the
// way it pairs on a person's machine — nobody types anything: the extension asks the native messaging host the
// daemon registered and is on the socket within five seconds of its worker appearing; the token it kept is the
// daemon's; the row's tab count is the browser's; the daemon's door closed and opened again is back within thirty
// seconds with no hand on Chrome; a browser whose host is gone comes back on what it kept and says why on its
// options page; and ten minutes of nothing but the beat leaves the service worker alive and the socket up. The
// idle length is `BRIEFY_E96_IDLE_S` (600): a developer's quick run shortens it by saying so; CI runs the spec's
// ten minutes.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { HEARTBEAT_MS, HOST_NAME, MISSED_BEATS } from '../../browser/protocol.js';
import { sleep } from '../../core/time.js';
import { browserEntry } from '../../ui/screens/browser-row.js';
import { closePage, openPage, pageCount, workerAlive, type Chrome, type Page } from '../browser-fixture.js';
import { browserUp, kept, options, statusOf, untilMs, type Stand } from '../browser-stand.js';
import { browserSaid as changes, caseGroup, held, OK_COLUMN, runEval, write, type Checks } from '../kit.js';

const CASE_COUNT = 5;
const CONNECT_WITHIN_MS = 5000;
const RECONNECT_WITHIN_MS = 30_000;
const SETTLE_MS = 3000;
const POLL_MS = 25;
const NEW_TABS = 2;
const MS_PER_S = 1000;
const IDLE_DEFAULT_S = 600;
const IDLE_S = Number(process.env['BRIEFY_E96_IDLE_S'] ?? String(IDLE_DEFAULT_S)) || IDLE_DEFAULT_S;
/** The spec's ten minutes; a shorter run is said in the case line so nobody reads it as the gate. */
const IDLE_SPEC_S = 600;

type Case = Checks & { readonly ok: boolean };

const rowOf = (s: Stand): string => {
  const b = s.screen().browser;
  return b === null ? 'no row' : `${browserEntry(b).name} · ${browserEntry(b).branch}`;
};

/** Nobody types anything: the extension asked the host and is on the socket, with the daemon's own token. */
const selfPaired = async (s: Stand, chrome: Chrome, page: Page, took: number | null): Promise<Case> => {
  const status = await statusOf(chrome, page, (t) => t.startsWith('connected'));
  const tabs = await pageCount(chrome);
  // The page just opened is counted here at once and on the row when the extension next says so: waited for, as the
  // other counts below are (CI's runner said 1 tab against 2 in the moment between).
  const said = `browser · connected · ${String(tabs)} tab${tabs === 1 ? '' : 's'}`;
  await untilMs(() => rowOf(s) === said, SETTLE_MS);
  return held([
    [`on the socket within ${String(CONNECT_WITHIN_MS)} ms of the worker appearing, no hand on it: ${took === null ? 'no' : `${String(took)} ms`}`, took !== null],
    [`the daemon logged the ask: ${s.logged.find((l) => l.includes('asked for the key')) ?? 'nothing'}`, s.logged.some((l) => l.includes('asked for the key'))],
    ['the token the browser kept is the daemon\'s', (await kept(chrome, page, 'g.token')) === s.cfg().browser.token && s.cfg().browser.token !== ''],
    [`the page says so: ${status}`, status.startsWith('connected')],
    [`the row counts the browser's tabs (${String(tabs)}): ${rowOf(s)}`, rowOf(s) === said],
    [`/browser pair is the state, not a step: ${s.link().pair()}`, s.link().pair().startsWith('browser: connected')],
  ]);
};

/** The browser's own count once a page it was asked to close has gone. Chrome answers the close before its list lets
 *  go of the page: read at once, the count still held it, the case waited on a row that had not moved, and then asked
 *  the bus for the close's word before it came (its one miss, 2026-09-27: `more 4 fewer 4`). */
const closed = async (chrome: Chrome, had: number): Promise<number> => {
  const end = Date.now() + SETTLE_MS;
  let now = await pageCount(chrome);
  while (now >= had && Date.now() < end) {
    await sleep(POLL_MS);
    now = await pageCount(chrome);
  }
  return now;
};

/** Tabs opened and closed by the browser: the row follows, and says the browser's own count. */
const tabs = async (s: Stand, chrome: Chrome): Promise<Case> => {
  const opened: Page[] = [];
  for (let i = 0; i < NEW_TABS; i += 1) opened.push(await openPage(chrome, 'about:blank'));
  const more = await pageCount(chrome);
  const grew = await untilMs(() => s.link().status().tabs === more, SETTLE_MS);
  const rowAfterOpen = rowOf(s);
  await closePage(chrome, opened[0] ?? { targetId: '', sessionId: '' });
  const fewer = await closed(chrome, more);
  const shrank = await untilMs(() => s.link().status().tabs === fewer, SETTLE_MS);
  return held([
    [`${String(NEW_TABS)} tabs opened → the row says ${String(more)}: ${rowAfterOpen}`, grew !== null && rowAfterOpen === `browser · connected · ${String(more)} tabs`],
    [`one closed → the row says ${String(fewer)}: ${rowOf(s)}`, shrank !== null && rowOf(s) === `browser · connected · ${String(fewer)} tabs`],
    [`the bus said both counts, in order: ${changes(s.seen).slice(-NEW_TABS).join(' ')}`, changes(s.seen).slice(-NEW_TABS).join(' ') === `connected:${String(more)} connected:${String(fewer)}`],
  ]);
};

/** The daemon's door closed and opened again on the same port and token: the extension is back on its own. */
const restart = async (s: Stand, chrome: Chrome): Promise<Case> => {
  const port = s.link().status().port;
  await s.restart();
  const down = s.link().status();
  const back = await untilMs(() => s.link().status().state === 'connected', RECONNECT_WITHIN_MS);
  return held([
    [`the door came back on port ${String(port)}: ${String(s.link().status().port)}`, s.link().status().port === port],
    [`down meanwhile: ${down.state}`, down.state === 'disconnected'],
    [`connected again within ${String(RECONNECT_WITHIN_MS / MS_PER_S)} s with no hand on Chrome: ${back === null ? 'no' : `${String(back)} ms`}`, back !== null],
    [`the worker is alive: ${String(await workerAlive(chrome))}`, await workerAlive(chrome)],
  ]);
};

/** The host's registration gone from the browser — a Briefy uninstalled, a folder wiped — and the door restarted:
 *  the extension comes back on what it kept, and its options page says what the host said. */
const hostGone = async (s: Stand, chrome: Chrome, page: Page): Promise<Case> => {
  const removed: string[] = [];
  for (const dir of s.registered) {
    await rm(join(dir, `${HOST_NAME}.json`), { force: true });
    removed.push(dir);
  }
  await s.restart();
  const back = await untilMs(() => s.link().status().state === 'connected', RECONNECT_WITHIN_MS);
  const word = await untilMs(async () => typeof (await kept(chrome, page, 'g.host')) === 'string' && (await kept(chrome, page, 'g.host')) !== '', SETTLE_MS);
  const said = await kept(chrome, page, 'g.host');
  return held([
    [`${String(removed.length)} registrations removed`, removed.length > 0],
    [`back on what it kept within ${String(RECONNECT_WITHIN_MS / MS_PER_S)} s: ${back === null ? 'no' : `${String(back)} ms`}`, back !== null],
    [`the host's word is kept for the page: ${typeof said === 'string' ? said : 'nothing'}`, word !== null && typeof said === 'string' && said !== ''],
  ]);
};

/** Nothing but the beat for the idle length: the worker is still there and the socket never dropped. */
const idle = async (s: Stand, chrome: Chrome, page: Page): Promise<Case> => {
  // No page of the extension's stays open: nothing but the socket and its beat may keep the worker.
  await closePage(chrome, page);
  const before = changes(s.seen).length;
  write(`  idle for ${String(IDLE_S)} s${IDLE_S < IDLE_SPEC_S ? ` (the spec's gate is ${String(IDLE_SPEC_S)} s; BRIEFY_E96_IDLE_S shortened this run)` : ''} …`);
  await sleep(IDLE_S * MS_PER_S);
  const since = changes(s.seen).slice(before);
  const alive = await workerAlive(chrome);
  const after = await options(chrome);
  const at = await kept(chrome, after, 'g.link.at');
  const beatAgo = typeof at === 'number' ? Date.now() - at : Number.POSITIVE_INFINITY;
  return held([
    [`the beat ran to the end — the worker answered ${String(Math.round(beatAgo / MS_PER_S))} s ago`, beatAgo < MISSED_BEATS * HEARTBEAT_MS],
    [`still connected after ${String(IDLE_S)} s: ${s.link().status().state}`, s.link().status().state === 'connected'],
    [`the socket never dropped meanwhile: ${since.join(' ') || 'nothing said'}`, !since.some((c) => c.startsWith('disconnected'))],
    [`the service worker is alive: ${String(alive)}`, alive],
    [`the idle length is the spec's: ${String(IDLE_S)} s`, IDLE_S >= IDLE_SPEC_S],
  ]);
};

await runEval<Checks>({
  id: 'e96',
  casesPath: 'src/evals/sets/e96.jsonl',
  defaultLimit: CASE_COUNT,
  columns: [OK_COLUMN, { key: 'checks', label: 'checks held', align: 'right' }],
  footer: 'gate: the extension pairs itself within 5 s, nobody types · the row counts the browser\'s tabs · a restarted door is back within 30 s unaided · a host gone still comes back on what it kept · 10 min idle keeps the worker alive',
  run: async () => {
    const { chrome, s } = await browserUp('e96');
    const took = await untilMs(() => s.link().status().state === 'connected', CONNECT_WITHIN_MS);
    const page = await options(chrome);
    const cases: readonly (readonly [string, () => Promise<Case>])[] = [
      ['e96-self-paired', () => selfPaired(s, chrome, page, took)],
      ['e96-tabs', () => tabs(s, chrome)],
      ['e96-restart', () => restart(s, chrome)],
      ['e96-host-gone', () => hostGone(s, chrome, page)],
      ['e96-idle', () => idle(s, chrome, page)],
    ];
    const group = await caseGroup('e96', 'browser', cases);
    await s.link().stop();
    await chrome.close();
    await s.close();
    return [group];
  },
});
