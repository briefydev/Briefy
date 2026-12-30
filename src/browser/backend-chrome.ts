// A Chrome of the daemon's own (T11): the fallback when no extension is paired, or Chrome policy blocks one. The
// same calls the extension answers (`protocol.ts`), answered here over the DevTools wire on a Chrome this
// launches — found on the machine (`chrome-find.ts`), started on a profile of Briefy's own under its home so
// the user logs in once and stays logged in across daemon restarts, headed or headless as the caller says, spoken
// to over its debugging pipe and no port (security pass, 2026-09-25). Nothing above knows which backend it is on:
// `backend.ts` picks. One tab per caller (T42), as the extension keeps them in Briefy's window. It quits once no page
// is open in it, and with the daemon: the pipe closes when the daemon goes, however it went — so the next
// call launches it again (the logins stay in the profile, and those a site keeps for the browser's life go along;
// the tabs do not), and a Chrome some earlier daemon left on
// a port is closed first. The recorder (T7) is the extension's — a page of Briefy's own is not the user's
// browsing — and says so. Its window never comes to the front (T50): the launch opens no window of its own —
// on macOS that first window activates the app and takes the keyboard — and every tab is made in the
// background, where `cdp-tab.ts` has it render as if focused; the person's terminal stays in front.
//
// And the person's own browser through its door (T44): the same calls on the browser they are signed in to,
// adopted by the port file its debug toggle writes (`cdp.ts adoptDoor`) — never launched, never closed, no
// `--user-data-dir`, no binary. One connection for the daemon's life, one "Allow"; a connection that ended is
// adopted again on the next call, and the "Allow" shows again. Its tabs are made in the person's own window, in
// the background, and only those are ever touched: a blank tab of theirs is not taken for the reader. Every
// click there is the browser's own — the runner asks for a real press (`page-scripts.ts real`).
import { mkdirSync } from 'node:fs';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { createCalls } from './calls.js';
import { thawing } from './frozen.js';
import { adoptDoor, doorOf, exited, isRecord, launchCdp, listening, retirePort, text, type Cdp, type Launched } from './cdp.js';
import { attachTab, type Asking, type CdpTab } from './cdp-tab.js';
import { allowDownloads, watchOpened } from './cdp-opened.js';
import { toggleOn, type LiveProfile } from './chrome-find.js';
import { bodyWords, pageScripts, type Scripts } from './page-scripts.js';
import { CALL_TIMEOUT_MS, NUMBERS, type Answer, type Asked, type Call } from './protocol.js';
import { replayOnCdp } from './cdp-replay.js';
import { forgetSession, restoreCookies, sessionCookies, type SessionCookie } from './session-cookies.js';

export type OwnDeps = {
  /** The binary, read at the launch: null on a machine with none. */
  readonly binary: () => Promise<string | null>;
  /** The profile directory: `$BRIEFY_HOME/chrome`, made on the first launch. */
  readonly profile: string;
  readonly log: (line: string) => void;
  /** The own Chrome came up or went: whoever says the browser's word says it again. */
  readonly changed?: () => void;
};

export type DoorChromeDeps = {
  /** The person's browsers with their live profiles, read at the call (`chrome-find.ts liveProfiles`). */
  readonly profiles: () => readonly LiveProfile[];
  readonly log: (line: string) => void;
  readonly changed?: () => void;
  /** How long the person is given to answer "Allow remote debugging?" — the picker's three minutes. */
  readonly allowMs: number;
};

/** Headed when a card may need the user at the keyboard — the profiles that ask — and headless where nobody is
 *  asked (the spec's rule); read at the launch, which the first call makes. Unsaid, a person is at the keyboard.
 *  `args`: what a stand adds to the launch (E116: a resolver rule that puts its fixture on a host of its own). */
type Launch = { readonly headless?: boolean; readonly args?: readonly string[] };

export type OwnChrome = {
  readonly ask: (call: Asked, o?: Launch & { readonly extraMs?: number }) => Promise<Result<Answer, string>>;
  readonly onFact: ReturnType<typeof createCalls>['onFact'];
  /** Up now, on the word alone (`/browser open`): launched or adopted, or why not. */
  readonly up: (o?: Launch) => Promise<Result<void, string>>;
  /** The tabs open in it, or 0 while it is not up. */
  readonly tabs: () => number;
  /** Its wire while it is up — for a second client of the same browser, an eval's eye: no socket of its own is
   *  opened for one, the own Chrome having none. */
  readonly wire: () => Cdp | null;
  /** Which browser this is while it is up — the own Chrome's binary, the person's browser by name — else ''. */
  readonly browser: () => string;
  /** Whether it reports the files its pages save. */
  readonly reportsFiles: () => boolean;
  readonly stop: () => Promise<void>;
};

type Live = { readonly up: Launched; readonly scripts: Scripts; readonly words: (type: string, body: string) => string; readonly tabs: Map<number, CdpTab>; readonly browser: string; /** Each caller's tab (T42). */ readonly readers: Map<string, CdpTab>; /** The files its pages are saving now. */ readonly saving: Set<string>; /** Tabs a tab of ours opened, numbered and said at once, still attaching. */ readonly coming: Map<number, Promise<unknown>>; /** The blank page an own Chrome was cleared on, until a reader takes it. */ readonly spare?: string };

/** Where a backend's browser comes from: the own Chrome launched, the person's adopted through its
 *  door. `adoptBlank`: whether a blank tab the browser already has may serve as the reader — the own Chrome's
 *  may, the person's never. `quits`: whether it is let go once nothing uses it — the own Chrome, never the person's.
 *  `takeDown`: the own Chrome closed whole; the person's left as it is, our tabs shut. */
type Source = {
  readonly bringUp: (o: Launch) => Promise<Result<{ readonly up: Launched; readonly browser: string; readonly said: string }, string>>;
  readonly real: boolean;
  readonly adoptBlank: boolean;
  readonly quits: boolean;
  readonly takeDown: (l: Live) => Promise<void>;
};

const BLANK = 'about:blank';
const NO_TAB = -1;
/** The tab replays load through: no caller's, and in use only while a replay is under way. */
const REPLAYING = 'replay requests';
/** No window at the launch (T50): the one Chrome opens on its own comes to the front; the reader tab, made in
 *  the background, does not. On this switch with its debugging pipe Chrome keeps itself alive with no window until
 *  `Browser.close` or the pipe's end (measured headed and headless, Chrome 148) — the person closing the window no
 *  longer ends the own Chrome under a goal. */
const NO_WINDOW: readonly string[] = ['--no-startup-window'];
/** The launch's switches: no window, and what the launch itself adds. */
const launchArgs = (o: Launch): readonly string[] => [...NO_WINDOW, ...(o.args ?? [])];
/** A close with no such tab to shut. */
const noneToClose = (o: Pick<Extract<Call, { type: 'close' }>, 'tabId' | 'caller'>, where: string): Answer => ({ of: 'error', code: 'no tab', text: `no tab of Briefy's for ${o.caller ?? `tab ${String(o.tabId ?? NO_TAB)}`} in ${where}` });
/** The recorder's calls are the extension's (T7): a page of Briefy's own Chrome is not the user's browsing. */
const NOT_HERE: Answer = { of: 'error', code: 'not here', text: 'recording is the extension\'s: a page of Briefy\'s own Chrome is not your browsing' };
export const NO_CHROME = 'browser: no Chrome on this machine to open — /browser pair says the one step that loads the extension into yours';

/** The page targets the browser has now. */
const pageTargets = async (cdp: Cdp): Promise<readonly { readonly targetId: string; readonly url: string }[]> => {
  const targets = await cdp.call('Target.getTargets');
  return (Array.isArray(targets['targetInfos']) ? targets['targetInfos'].filter(isRecord) : []).filter((t) => t['type'] === 'page').map((t) => ({ targetId: text(t['targetId']), url: text(t['url']) }));
};

/** A blank page in an own Chrome just launched, made before anything is shown in it, and the browser's session cookies
 *  cleared on it: what it kept of the last one's sign-ins is not Briefy's to give. The first reader takes the page. */
const clearedPage = async (cdp: Cdp): Promise<string | undefined> => {
  const made = await tryCatch(async () => text((await cdp.call('Target.createTarget', { url: BLANK, background: true }))['targetId']));
  await forgetSession(cdp).catch(() => 0);
  return made.ok ? made.value : undefined;
};

/** The own Chrome's source: launched on its pipe. A Chrome an earlier daemon left on the profile with a port is
 *  closed as this source is made — at the daemon's boot, so its port is shut then, not at the first goal — and
 *  every launch waits for that. */
const ownSource = (d: OwnDeps): Source => {
  const retired = retirePort(d.profile);
  return {
    bringUp: async (o) => {
      const headless = o.headless ?? false;
      const binary = await d.binary();
      if (binary === null) return err(NO_CHROME);
      mkdirSync(d.profile, { recursive: true });
      await retired;
      const up = await launchCdp(binary, d.profile, { headless, args: launchArgs(o) });
      return up.ok ? ok({ up: up.value, browser: binary, said: `own Chrome up — ${binary}${headless ? ' · headless' : ''}` }) : up;
    },
    real: false,
    adoptBlank: true,
    quits: true,
    takeDown: async (l) => {
      await l.up.cdp.call('Browser.close').catch(() => undefined);
      l.up.cdp.close();
      if (l.up.child !== null) await exited(l.up.child);
    },
  };
};

/** A tab's answer — or, where the tab closed under the call, the answer that says so, as a tab that is not there
 *  answers: the call's own rejection reached nothing that waited on it and took the whole daemon down, twice in one proof
 *  run (tab 12, then tab 2, mid-capture; proof run 18, 2026-09-30), and the PR that was filming with it. */
export const answeredOrClosed = async (act: () => Promise<Answer>): Promise<Answer> => {
  const answered = await tryCatch(act);
  return answered.ok ? answered.value : { of: 'error', code: 'tab closed', text: answered.error.message };
};

/** A snapshot call as the document's own scripts are asked it. */
const ofDocument = ({ type, filter, plain, whole, find, observations }: Extract<Call, { type: 'snapshot' }>): Asking => ({ type, filter, ...(plain === undefined ? {} : { plain }), ...(whole === undefined ? {} : { whole }), ...(find === undefined ? {} : { find }), ...(observations === undefined ? {} : { observations }) });

/** The first of the person's browsers whose door is open: the toggle on in its `Local State`, and the port its
 *  file names answering on loopback — a file a closed browser left is no door. */
export const openDoor = async (profiles: readonly LiveProfile[]): Promise<LiveProfile | null> => {
  for (const p of profiles) {
    const door = toggleOn(p.profile) ? doorOf(p.profile) : null;
    if (door !== null && (await listening(door.port))) return p;
  }
  return null;
};

/** The person's browser's source: adopted through the open door, never launched, never closed. */
const doorSource = (d: DoorChromeDeps): Source => ({
  bringUp: async () => {
    const at = await openDoor(d.profiles());
    if (at === null) return err('browser: no browser of yours has its debug door open — /browser pair says the one checkbox');
    const up = await adoptDoor(at.profile, d.allowMs);
    return up.ok ? ok({ up: up.value, browser: at.browser, said: `your ${at.browser} adopted through its debug door` }) : err(`browser: ${at.browser} — ${up.error}`);
  },
  real: true,
  adoptBlank: false,
  quits: false,
  takeDown: async (l) => {
    for (const tab of l.tabs.values()) await tab.close();
    l.up.cdp.close();
  },
});

const chromeOn = (src: Source, d: { readonly log: (line: string) => void; readonly changed?: () => void }): OwnChrome => {
  const calls = createCalls();
  let live: Live | null = null;
  let starting: Promise<Result<Live, string>> | null = null;
  /** The last browser on its way out: the next one waits, as the two share a profile. */
  let leaving: Promise<unknown> = Promise.resolve();
  /** The calls under way, and whether the person opened it themselves (`/browser open`): it stays until they close it. */
  let calling = 0, opened = false, reportsFiles = false;
  /** Tab numbers go on from one browser to the next, so a number from before never names another caller's tab. */
  let numbered = 0;
  /** The sign-ins that would go with a browser let go unasked, for the next one. */
  let carried: readonly SessionCookie[] = [];
  /** The live browser's, as read when a tab of ours last closed: null where they could not be. */
  let jar: readonly SessionCookie[] | null = [];

  const gone = (why: string): void => {
    if (live === null) return;
    live = null;
    opened = false;
    calls.dropAll(why);
    d.log(`browser: ${why}`);
    d.changed?.();
  };
  const letGo = async (l: Live): Promise<void> => {
    live = null;
    opened = false;
    const down = src.takeDown(l);
    leaving = down.catch(() => undefined);
    await down;
    calls.dropAll('the browser was let go');
    d.changed?.();
  };
  /** The browser let go once nothing uses it, looked at where a use ends: a call answered, a page closed, a file saved. */
  const letGoUnused = async (): Promise<void> => {
    const l = live;
    const free = (): boolean => live === l && calling === 0 && !opened;
    if (l === null || !src.quits || !free()) return;
    // Every page counts, a blank one or a popup nobody asked for too: it may be the person's, or a sign-in's.
    const looked = await tryCatch(async () => (await pageTargets(l.up.cdp)).some((t) => t.targetId !== l.readers.get(REPLAYING)?.targetId && (t.targetId !== l.spare || [...l.tabs.values()].some((tab) => tab.targetId === t.targetId))) || l.saving.size > 0);
    if (!looked.ok || looked.value) return;
    // One whose cookies could not be read stays up, rather than lose a sign-in.
    if (jar === null || !free()) return;
    carried = jar;
    d.log(`browser: ${l.browser} closed — no page is open in it`);
    await letGo(l);
  };
  const useEnded = (): void => { void letGoUnused().catch(() => undefined); };
  const bringUp = async (o: Launch): Promise<Result<Live, string>> => {
    await leaving;
    const [scripts, words] = await Promise.all([pageScripts(NUMBERS, { real: src.real }), bodyWords()]);
    if (!scripts.ok) return scripts;
    if (!words.ok) return words;
    const up = await src.bringUp(o);
    if (!up.ok) return up;
    // Never the person's browser, which `quits` leaves out.
    const spare = src.quits ? await clearedPage(up.value.up.cdp) : undefined;
    const now: Live = { up: up.value.up, scripts: scripts.value, words: words.value, tabs: new Map(), browser: up.value.browser, readers: new Map(), saving: new Set(), coming: new Map(), ...(spare === undefined ? {} : { spare }) };
    await now.up.cdp.call('Target.setDiscoverTargets', { discover: true });
    now.up.cdp.onClose(() => {
      gone(`${up.value.browser} — the connection closed`);
    });
    now.up.cdp.on((method, p) => {
      if (method !== 'Target.targetDestroyed') return;
      for (const [id, tab] of now.tabs) if (tab.targetId === p['targetId']) now.tabs.delete(id);
      for (const [who, tab] of now.readers) if (tab.targetId === p['targetId']) now.readers.delete(who);
      d.changed?.();
      useEnded();
    });
    // A tab a tab of ours opened is ours too, and a file a page saves is said (`cdp-opened.ts`).
    watchOpened({ cdp: now.up.cdp, tabs: () => now.tabs, adopt: (targetId) => adoptSoon(now, targetId), pushed: (tabId, fact) => { calls.pushed(tabId, fact); }, saving: now.saving, saved: useEnded });
    jar = [];
    live = now;
    d.log(`browser: ${up.value.said}`);
    d.changed?.();
    return ok(now);
  };
  const ensure = (o: Launch): Promise<Result<Live, string>> => {
    if (live !== null) return Promise.resolve(ok(live));
    starting ??= bringUp(o).finally(() => {
      starting = null;
    });
    return starting;
  };
  /** A page target as a tab of ours, numbered from one. */
  const adoptTarget = (l: Live, targetId: string): Promise<Result<CdpTab, string>> => {
    numbered += 1;
    return attachAs(l, numbered, targetId);
  };
  /** A target a tab of ours opened: its number now — said at once, so the hands can follow within the batch that
   *  opened it — and its attach under way, which a call on it waits for (`onTab`). */
  const adoptSoon = (l: Live, targetId: string): number => {
    numbered += 1;
    const tabId = numbered;
    const ready = attachAs(l, tabId, targetId).then(fresh).finally(() => l.coming.delete(tabId));
    l.coming.set(tabId, ready);
    return tabId;
  };
  /** An opened tab whose page loaded before the attach — a popup is up in a frame — loaded again, so its scripts
   *  are in from its start: in the document that was there, the runner's binding is not, and a program never answers. */
  const fresh = async (tab: Result<CdpTab, string>): Promise<void> => {
    const url = tab.ok ? tab.value.url() : '';
    // A reload keeps the window's opener, which a popup's sign-in answers through; a navigate would not.
    if (tab.ok && url !== '' && url !== BLANK) await tab.value.call('Page.reload').catch(() => undefined);
  };
  const attachAs = async (l: Live, tabId: number, targetId: string): Promise<Result<CdpTab, string>> => {
    const tab = await attachTab({ cdp: l.up.cdp, scripts: l.scripts, tabId, targetId, pushed: (f, frame) => { calls.pushed(tabId, f, frame); } });
    if (tab.ok) l.tabs.set(tabId, tab.value);
    return tab;
  };
  /** The last browser's sign-ins given to this one, before its first page is asked for. */
  const signedInAgain = async (l: Live): Promise<void> => {
    const refused = await restoreCookies(l.up.cdp, carried);
    carried = [];
    if (refused > 0) d.log(`browser: ${String(refused)} cookies of the last browser were not taken back — a site may ask to sign in again`);
  };
  /** The caller's tab (T42): the one every `read(url)` of theirs lands in — a blank page the own Chrome
   *  has, else one made in the background: a foreground tab, like `Target.activateTarget`, brings the window to
   *  the front (measured). */
  const readerTab = async (l: Live, caller: string): Promise<Result<CdpTab, string>> => {
    const kept = l.readers.get(caller);
    if (kept !== undefined) return ok(kept);
    const blank = src.adoptBlank ? (await pageTargets(l.up.cdp)).find((t) => t.url === BLANK && ![...l.tabs.values()].some((tab) => tab.targetId === t.targetId)) : undefined;
    const targetId = blank?.targetId ?? text((await l.up.cdp.call('Target.createTarget', { url: BLANK, background: true }))['targetId']);
    const tab = await adoptTarget(l, targetId);
    if (tab.ok) l.readers.set(caller, tab.value);
    await signedInAgain(l);
    const refused = await allowDownloads(l.up.cdp);
    reportsFiles = refused === '';
    if (refused !== '') d.log(`browser: ${l.browser} will not save or report downloads — ${refused}`);
    return tab;
  };
  const tabOf = (l: Live, tabId: number): CdpTab | null => l.tabs.get(tabId) ?? null;
  const noTab = (l: Live, tabId: number): Answer => ({ of: 'error', code: 'no tab', text: `tab ${String(tabId)} is not one of Briefy's in ${l.browser}` });
  /** A call on a tab, answered by it (`answeredOrClosed`). */
  const onTab = async (l: Live, tabId: number, act: (tab: CdpTab) => Promise<Answer>): Promise<Answer> => {
    await l.coming.get(tabId);
    const tab = tabOf(l, tabId);
    return tab === null ? noTab(l, tabId) : answeredOrClosed(() => act(tab));
  };
  /** The calls that name a tab, answered by it. */
  const onNamedTab = (l: Live, call: Extract<Call, { tabId: number }>): Promise<Answer> => {
    switch (call.type) {
      case 'snapshot':
        return onTab(l, call.tabId, (tab) => tab.askMirror(ofDocument(call), call.frame));
      case 'get_text':
        return onTab(l, call.tabId, (tab) => tab.askMirror({ type: 'get_text' }, call.frame));
      case 'run':
        return onTab(l, call.tabId, (tab) => tab.run(call.steps, call.frame, call.observations, call.real));
      case 'capture':
        return onTab(l, call.tabId, (tab) => tab.capture(call.clips ?? []));
      case 'press':
        return onTab(l, call.tabId, (tab) => tab.press(call.box, { hover: call.hover ?? false }));
      case 'viewport':
        return onTab(l, call.tabId, (tab) => tab.viewport(call.width, call.height));
      case 'cdp':
        return onTab(l, call.tabId, (tab) => tab.debug(call.method, call.params ?? {}, call.wait));
    }
  };
  /** A tab of ours shut when its caller is done (T42) — named by the tab or by the caller: its target closed, the
   *  caller holding it freed. */
  const named = (l: Live, o: Pick<Extract<Call, { type: 'close' }>, 'tabId' | 'caller'>): CdpTab | null => (o.tabId === undefined ? l.readers.get(o.caller ?? '') : tabOf(l, o.tabId)) ?? null;
  const closed = async (l: Live, o: Pick<Extract<Call, { type: 'close' }>, 'tabId' | 'caller'>): Promise<Answer> => {
    const tab = named(l, o);
    if (tab === null) return noneToClose(o, l.browser);
    if (src.quits) {
      const cookies = await tryCatch(() => sessionCookies(l.up.cdp));
      jar = cookies.ok ? cookies.value : null;
    }
    await tab.close();
    l.tabs.delete(tab.tabId);
    for (const [who, t] of l.readers) if (t === tab) l.readers.delete(who);
    return { of: 'closed', tabId: tab.tabId };
  };
  /** The calls on the caller's tab, or on none: a navigate that names no tab lands in the caller's, a replay loads
   *  through one of its own, the recorder's is not here. */
  const handle = (l: Live, call: Call): Promise<Answer> => {
    if (call.type === 'record') return Promise.resolve(NOT_HERE);
    if (call.type === 'close') return closed(l, call);
    if (call.type === 'navigate' && call.tabId !== undefined) return onTab(l, call.tabId, (tab) => tab.navigate(call.url));
    return call.type === 'navigate' || call.type === 'replay' ? onReader(l, call) : onNamedTab(l, call);
  };
  /** A navigate that names no tab lands in the caller's; a replay loads through one of its own. */
  const onReader = async (l: Live, call: Extract<Call, { type: 'navigate' | 'replay' }>): Promise<Answer> => {
    const reader = await readerTab(l, call.type === 'navigate' ? (call.caller ?? '') : REPLAYING);
    if (!reader.ok) return { of: 'error', code: 'no tab', text: reader.error };
    return call.type === 'navigate' ? reader.value.navigate(call.url) : replayOnCdp({ cdp: l.up.cdp, tab: reader.value, words: l.words }, call.requests, NUMBERS.replayChars);
  };
  return {
    ask: thawing(async (call, o = {}) => {
      // Closing a tab needs the Chrome that holds it, never a new one: every task's end sends a close.
      if (call.type === 'close' && live === null && starting === null) return ok(noneToClose(call, 'a browser that is not up'));
      calling += 1;
      try {
        const l = await ensure(o);
        if (!l.ok) return l;
        return await calls.ask((m) => { void handle(l.value, m).then((a) => { calls.answered(m.id, a); }); }, call, CALL_TIMEOUT_MS + (o.extraMs ?? 0));
      } finally {
        calling -= 1;
        useEnded();
      }
    }),
    onFact: calls.onFact,
    up: async (o = {}) => {
      const l = await ensure(o);
      opened = l.ok;
      return l.ok ? ok(undefined) : l;
    },
    tabs: () => live?.tabs.size ?? 0,
    wire: () => live?.up.cdp ?? null,
    browser: () => live?.browser ?? '',
    reportsFiles: () => reportsFiles,
    stop: async () => {
      carried = [];
      // Told to close: its sign-ins go now, not at the next start; one that no longer answers is cleared then.
      if (live !== null && src.quits) await forgetSession(live.up.cdp).catch(() => 0);
      await (live === null ? leaving : letGo(live));
    },
  };
};

export const createOwnChrome = (d: OwnDeps): OwnChrome => chromeOn(ownSource(d), d);
/** The person's own browser through its debug door (T44). */
export const createDoorChrome = (d: DoorChromeDeps): OwnChrome => chromeOn(doorSource(d), d);
