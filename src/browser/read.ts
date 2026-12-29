// `read(url)` (T4, D2 "callers see goals, not clicks", D12 "one line or one table"): the reader tab is sent to the
// URL, the page is given until it has loaded — the `loaded` fact the page pushes once its document is complete
// and a frame is drawn (T45), never a sleep, and never the quiet after it: a page that keeps a request in flight
// is read as it stands, which is what a person sees — and its words come back without their chrome, a table's rows
// among them, in parts that each say where the next starts. Reads go one at a time: one reader tab, one page on it.
// A page that never loads is read anyway after `READ_SETTLE_MS`, and the answer says so.
import { GOAL } from '../core/budgets.js';
import { onAbort, withAbort } from '../core/abort.js';
import { packed } from '../core/fit.js';
import { err, ok, type Result } from '../core/result.js';
import type { Image } from '../providers/types.js';
import type { Backend } from './backend.js';
import type { Answer, Box, Fact } from './protocol.js';

/** What a read answers: one part of the page's lines under its title and where it ended up — line `from` on, of
 *  `total`, and `next`, the line the following part starts at, absent on the last. `where` (T33 reopened): said when
 *  the page was not read in the person's own browser, so a logged-out page is never taken for theirs. */
export type Page = { readonly url: string; readonly title: string; readonly settled: boolean; readonly where?: string; readonly lines: readonly string[]; readonly from: number; readonly total: number; readonly next?: number; readonly links?: readonly PageLink[]; /** Said when the browser's extension sent no word of links: the page may have some. */ readonly unlinked?: string };
/** A link among a part's lines: its words, its address, and the line it stands in, counted as `from` is. */
type PageLink = { readonly line: number; readonly text: string; readonly url: string };

/** The characters of whole lines one part holds, about three thousand tokens. */
const PART_CHARS = 12_000;
/** A page that settled with no words at all is still filling in — a feed, an app's shell: LinkedIn's feed settles
 *  in two seconds and has its words at six (measured 2026-09-24), and the read had answered `lines: []` — so the
 *  words are asked again, this long at most. */
const WORDS_WAIT_MS = 8000;
const WORDS_POLL_MS = 500;
const READ_SETTLE_MS = 10_000;
const SCHEMES = new Set(['http:', 'https:']);
export const TURN_STOPPED = 'browser: the turn was stopped';
const stopped = (signal?: AbortSignal): boolean => signal?.aborted === true;

/** The URL a read may go to: the web, and nothing of the browser's own (`chrome://`, `file:`, `javascript:`). */
export const readable = (text: string): Result<string, string> => {
  const raw = text.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:/iu.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return err(`not a URL: ${raw}`);
  }
  return SCHEMES.has(url.protocol) ? ok(url.href) : err(`browser: only http and https pages are read, not ${url.protocol}`);
};

const linkChars = (links: readonly PageLink[]): number => links.reduce((n, l) => n + l.text.length + l.url.length + 1, 0);
/** The part of a page's lines from line `from` that fits `PART_CHARS` with the links in them; a line too long to fit
 *  alone comes whole. */
export const partOf = (all: readonly string[], from: number, links: readonly PageLink[] = []): Pick<Page, 'lines' | 'from' | 'total' | 'next' | 'links'> => {
  const by = Map.groupBy(links, (l) => l.line);
  const rows = all.map((line, i) => ({ line, links: by.get(i + 1) ?? [] }));
  const part = packed(rows.slice(from - 1), PART_CHARS, (row) => row.line.length + 1 + linkChars(row.links))[0] ?? [];
  const to = from - 1 + part.length, held = part.flatMap((row) => row.links);
  return { lines: part.map((row) => row.line), from, total: all.length, ...(to < all.length ? { next: to + 1 } : {}), ...(held.length === 0 ? {} : { links: held }) };
};

/** `frame` (T38): the frame the fact is about; none for the top document. */
type Heard = { readonly tabId: number; readonly fact: Fact; readonly frame?: number };

/** Every fact the link fans from here on, kept in order, and a wait for the next one: what a read and a goal
 *  (T5) both listen with. `off` stops it. */
export type Ears = { readonly heard: readonly Heard[]; readonly onMore: (l: (h: Heard) => void) => () => void; readonly off: () => void };

export const listenFacts = (link: Pick<Backend, 'onFact'>): Ears => {
  const heard: Heard[] = [];
  const later = new Set<(h: Heard) => void>();
  const off = link.onFact((tabId, fact, frame) => {
    const h = { tabId, fact, ...(frame === undefined ? {} : { frame }) };
    heard.push(h);
    for (const l of later) l(h);
  });
  return { heard, onMore: (l) => { later.add(l); return () => { later.delete(l); }; }, off };
};

/** The first `loaded` on the tab after the `route` its navigation commits (T45) — or the clock. An `idle` counts
 *  too: it is the later of the two on a page that says both, and the only one an extension from before T45 says.
 *  `from` is where the facts stood before the act: what came before it is not this act's. */
export const settled = (ears: Ears, tabId: number, o: { readonly from: number; readonly ms: number; readonly routed: boolean; readonly signal?: AbortSignal | undefined }): Promise<boolean> =>
  new Promise((resolve) => {
    if (stopped(o.signal)) { resolve(false); return; }
    let routed = o.routed;
    const read = (h: Heard): boolean => {
      // A frame's own load or idle settles nothing of the page's (T38).
      if (h.tabId !== tabId || h.frame !== undefined) return false;
      if (h.fact.kind === 'route') routed = true;
      return routed && (h.fact.kind === 'loaded' || h.fact.kind === 'idle');
    };
    if (ears.heard.slice(o.from).some(read)) {
      resolve(true);
      return;
    }
    let unlisten = (): void => undefined;
    const done = ({ loaded }: { readonly loaded: boolean }): void => {
      clearTimeout(timer);
      off();
      unlisten();
      resolve(loaded);
    };
    const timer = setTimeout(() => { done({ loaded: false }); }, o.ms);
    const off = ears.onMore((h) => { if (read(h)) done({ loaded: true }); });
    unlisten = onAbort(o.signal, () => { done({ loaded: false }); });
  });

/** A test's patience; the daemon's is `READ_SETTLE_MS` and `WORDS_WAIT_MS`. `caller` (T42): whose tab and whose turn. */
type Options = { readonly settleMs?: number; readonly wordsMs?: number; readonly caller?: string; readonly screenshots?: boolean; readonly signal?: AbortSignal | undefined; readonly from?: number | undefined };

const rememberPage = (link: Backend, tabId: number, url: string, o: Options & { readonly keep: KeepScreen | undefined }): void => {
  o.keep?.(() => captureScreen(link, tabId));
  landed(o.caller ?? '', url);
};

const wordsPause = (signal?: AbortSignal): Promise<void> => new Promise((resolve) => {
  let unlisten = (): void => undefined;
  const done = (): void => { clearTimeout(timer); unlisten(); resolve(); };
  const timer = setTimeout(done, WORDS_POLL_MS);
  unlisten = onAbort(signal, done);
});

const emptyWords = (text: Result<Answer, string>): boolean => text.ok && text.value.of === 'get_text' && text.value.text.trim() === '' && (text.value.table ?? []).length === 0;

/** The page's words, asked again while there are none — the page still filling in — for `wordsMs` at most. A
 *  goal's look asks the same way: a click that routed GitHub to /repos was read before the list drew, and the
 *  goal came back with no words and a guess that the user was signed out (2026-09-24). */
export const wordsOf = async (link: Backend, tabId: number, o: Options): ReturnType<Backend['ask']> => {
  const end = Date.now() + (o.wordsMs ?? WORDS_WAIT_MS);
  for (;;) {
    if (stopped(o.signal)) return err(TURN_STOPPED);
    const text = await link.ask({ type: 'get_text', tabId });
    if (stopped(o.signal)) return err(TURN_STOPPED);
    if (!emptyWords(text) || Date.now() >= end) return text;
    await wordsPause(o.signal);
  }
};

const UNLINKED = 'this browser extension is older and sent no links; reload it';
/** The text carries a table's rows where they stand, so text and tables come together. */
const pageOf = (text: Extract<Answer, { readonly of: 'get_text' }>, head: Pick<Page, 'url' | 'title' | 'settled'>, from: number): Page =>
  ({ ...head, ...partOf(text.text.split('\n').filter((l) => l !== ''), from, (text.links ?? []).map((l) => ({ ...l, line: l.line + 1 }))), ...(text.links === undefined ? { unlinked: UNLINKED } : {}) });

/** Release only the debugger attachment; cancellation must not leave it on the person's page. */
const releaseTab = async (link: Backend, tabId: number | undefined): Promise<void> => {
  if (tabId === undefined) return;
  if (link.release === undefined) await link.ask({ type: 'press', tabId });
  else await link.release(tabId);
};

/** The link with its calls counted (T49), and cleanup kept available after cancellation. */
export type Counted = Backend & { readonly made: () => number; readonly release: (tabId: number) => Promise<void> };
export const counting = (link: Backend, signal?: AbortSignal): Counted => {
  let made = 0;
  const released = new Set<number>();
  const release = async (tabId: number): Promise<void> => {
    if (released.has(tabId)) return;
    released.add(tabId);
    made += 1;
    await releaseTab(link, tabId);
  };
  return { ...link, ask: async (call, o) => {
    if (stopped(signal)) return err(TURN_STOPPED);
    made += 1;
    const result = await link.ask(call, o);
    if (result.ok && result.value.of === 'navigate') {
      released.delete(result.value.tabId);
      if (stopped(signal)) await release(result.value.tabId).catch(() => undefined);
    }
    return stopped(signal) ? err(TURN_STOPPED) : result;
  }, release, made: () => made };
};
const navigatedTab = (answer: Result<Answer, string>): number | undefined => answer.ok && answer.value.of === 'navigate' ? answer.value.tabId : undefined;

/** Where the tab landed: the last route its own document committed, else what the navigate said — the address it
 *  went to; an extension from before 2026-09-30 said the tab's URL *before* it went, `about:blank` on a new tab (the
 *  Hacker News read, 2026-09-24). */
export const landedOn = (ears: Ears, tabId: number, said: string): string => {
  const route = ears.heard.findLast((h) => h.tabId === tabId && h.frame === undefined && h.fact.kind === 'route');
  return route?.fact.kind === 'route' && route.fact.data.url !== '' ? route.fact.data.url : said;
};

const readOnce = async (link: Backend, url: string, o: Options, keep?: KeepScreen): Promise<Result<Page, string>> => {
  const ears = listenFacts(link);
  let opened: number | undefined;
  try {
    const went = await reach(link, url, o);
    opened = navigatedTab(went);
    if (stopped(o.signal)) return err(TURN_STOPPED);
    if (!went.ok) return went;
    if (went.value.of !== 'navigate') return err(went.value.of === 'error' ? `browser: ${went.value.text}` : 'browser: the wrong answer came back');
    const tabId = went.value.tabId;
    const quiet = await settled(ears, tabId, { from: 0, ms: settleOf(o), routed: false, signal: o.signal });
    const text = await wordsOf(link, tabId, o);
    if (stopped(o.signal)) return err(TURN_STOPPED);
    if (!text.ok) return text;
    if (text.value.of !== 'get_text') return err(text.value.of === 'error' ? `browser: ${text.value.text}` : 'browser: the wrong answer came back');
    const head = { url: landedOn(ears, tabId, went.value.url), title: text.value.title, settled: quiet };
    rememberPage(link, tabId, head.url, { ...o, keep });
    return ok(pageOf(text.value, head, o.from ?? 1));
  } finally {
    ears.off();
    void releaseTab(link, opened).catch(() => undefined);
  }
};

/** Where each caller's tab was left (2026-09-24): the page its last read or goal ended on — where a goal that names
 *  no site goes on from ("report the URL of this page" had answered "say where to start"). */
type Screen = () => Promise<Result<Image, string>>;
type KeepScreen = (screen: Screen) => void;
const lastAt = new Map<string, { readonly url: string; readonly screen?: Screen }>();
export const landedAt = (caller: string): string | undefined => {
  const url = lastAt.get(caller)?.url;
  return url === '' ? undefined : url;
};
export const landed = (caller: string, url: string, screen: Screen | undefined = lastAt.get(caller)?.screen): void => {
  if (url !== '') lastAt.set(caller, { url, ...(screen === undefined ? {} : { screen }) });
};

/** `view`: the picture in the viewport's own pixels, so a point read off it is one a hand can take. The existing capture act, without navigating or waiting for the drive's lane (it may be awaiting this worker). */
export const captureScreen = async (link: Backend, tabId: number, view = { w: 0, h: 0 }): Promise<Result<Image, string>> => {
  const shot = await link.ask({ type: 'capture', tabId, ...(view.w === 0 ? {} : { clips: [{ x: 0, y: 0, ...view }] }) });
  if (!shot.ok) return shot;
  if (shot.value.of !== 'capture') return err(shot.value.of === 'error' ? shot.value.text : 'the browser did not return a screenshot');
  const data = shot.value.crops?.find((crop) => crop !== '') ?? shot.value.image;
  return data.trim() === '' ? err('the browser returned an empty screenshot') : ok({ mediaType: 'image/jpeg', data });
};

/** One picture of the tab cut into the crops asked for (T6): the backend takes it once and cuts it as many
 *  times, so six looks at one screen cost one capture. A capture that fails is no crop, which is no look. */
export const cropsOn =
  (link: Backend, tabId: number) =>
  async (clips: readonly Box[]): Promise<readonly string[]> => {
    const shot = await link.ask({ type: 'capture', tabId, clips: [...clips] });
    return shot.ok && shot.value.of === 'capture' ? (shot.value.crops ?? []) : clips.map(() => '');
  };

/** Only a page this caller opened with worker-owned tools can be photographed; never another task's tab. */
export const screenshotOf = (caller: string): Promise<Result<Image, string>> =>
  lastAt.get(caller)?.screen?.() ?? Promise.resolve(err('no paired-browser page is open for this task; use browser do/check/read first'));

/** Release the camera with the task's tab, retaining the old resume URL and no backend/session reference. */
export const forgetScreenshot = (caller: string): void => {
  const known = lastAt.get(caller);
  if (known !== undefined) lastAt.set(caller, { url: known.url });
};

/** Registration belongs to this page opening. A close or another turn revokes it even before navigation answers. It
 *  registers the camera only: where the tab was left is the page a read or a goal *ended* on (`landed`), so a goal
 *  stopped after its tab opened leaves the page before it standing. */
export const keepScreenshot = (caller: string): KeepScreen => {
  const held = { url: landedAt(caller) ?? '' };
  lastAt.set(caller, held);
  return (screen) => {
    if (lastAt.get(caller) === held) lastAt.set(caller, { url: held.url, screen });
  };
};

/** Each caller's turn (T42): a caller's reads, goals and replays take their turn behind one another on the
 *  caller's own tab; callers run beside each other, `GOAL.tabs` at once, and the next waits for a tab to free. */
const lanes = new Map<string, Promise<unknown>>();
let running = 0;
const waiting: (() => void)[] = [];

/** Whether no caller has anything on a tab now: what learning waits for (`learn.ts`). */
export const idleNow = (): boolean => lanes.size === 0 && running === 0;

/** How many callers wait for a turn now, for the browser's word. */
export const waitingNow = (): number => waiting.length;

/** A turn among the `GOAL.tabs`: taken when one is free, else queued in order. */
const aTurn = (signal?: AbortSignal): Promise<void> => {
  if (stopped(signal)) return Promise.reject(new Error(TURN_STOPPED));
  if (running < GOAL.tabs) {
    running += 1;
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    let unlisten = (): void => undefined;
    const admit = (): void => { unlisten(); running += 1; resolve(); };
    waiting.push(admit);
    unlisten = onAbort(signal, () => {
      const index = waiting.indexOf(admit);
      if (index < 0) return;
      waiting.splice(index, 1);
      unlisten();
      reject(new Error(TURN_STOPPED));
    });
  });
};
const turnOver = (): void => {
  running -= 1;
  waiting.shift()?.();
};

/** `job` run in the caller's lane, after whatever the caller queued before, once a turn is free. */
export const inTurn = <T>(caller: string, job: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
  const before = lanes.get(caller) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(async () => {
    await aTurn(signal);
    try {
      if (stopped(signal)) throw new Error(TURN_STOPPED);
      return await job();
    } finally { turnOver(); }
  });
  // Cancellation ends the caller's wait, never the queue's ownership of an executing page action.
  lanes.set(caller, mine);
  void mine.catch(() => undefined).finally(() => { if (lanes.get(caller) === mine) lanes.delete(caller); });
  return withAbort(mine, signal);
};

/** How long a read waits for its page to settle. */
const settleOf = (o: Options): number => o.settleMs ?? READ_SETTLE_MS;

/** A caller's tab on an address, navigated now. */
export const reach = async (link: Backend, url: string, o: { readonly caller?: string; readonly show?: boolean; readonly signal?: AbortSignal | undefined }): Promise<Result<Answer, string>> => {
  if (stopped(o.signal)) return err(TURN_STOPPED);
  const caller = o.caller ?? '';
  return link.ask({ type: 'navigate', url, ...(caller === '' ? {} : { caller }), ...(o.show === true ? { show: true } : {}) });
};

/** One page, read: navigate, wait for the load, take the words — on the caller's tab, in the caller's turn. */
export const readPage = (link: Backend, url: string, o: Options = {}): Promise<Result<Page, string>> =>
  inTurn(o.caller ?? '', () => {
    forgetScreenshot(o.caller ?? '');
    return readOnce(link, url, o, o.screenshots === true ? keepScreenshot(o.caller ?? '') : undefined);
  }, o.signal).catch((cause: unknown) => {
    if (stopped(o.signal)) return err(TURN_STOPPED);
    throw cause;
  });
