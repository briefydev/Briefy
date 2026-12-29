// The backend a browser call runs on: the interface all three implement, and the one rule that picks.
// The interface is the wire's calls — `snapshot` · `get_text` · `navigate` · `run` · `capture` — under one `ask`,
// and the facts a tab pushes under `onFact`; the extension in the user's Chrome (`clients/browser.ts`) answers
// them over its socket, the user's own browser through its debug door and the daemon's own Chrome
// (`backend-chrome.ts`) over the DevTools wire, and the driver, the reader, the goals and the replay above hold a
// `Backend` and never know which. The rule, in order: the extension when it is paired and on its socket — or on its way
// there (it asked for the key and is a moment from the socket; waited for, a few seconds at most); the door when its
// toggle is on (the person ticked "Allow remote debugging for this browser instance" at `chrome://inspect`, and
// their browser answers on the port it wrote — signed in as them, no extension); else
// **Briefy's own window, signed in to nothing, at once**, and the line says so with the way to use yours (`IN_OWN`).
// No card asks whose browser: choosing one is none of what may hold work, and the own window is the least it can reach.
// It never opens without a word: its line says so. `/browser always extension|door|own` is the one keeper (`config.json
// browser.always`). Headless where nobody typed the line on full-auto, headed where a person may have to sign in. Every
// backend says where it ran, so a goal's line can. One picker per process, as there is one link.
import { err, ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { Profile } from '../harness/modes.js';
import type { BrowserDeps, BrowserLink } from '../clients/browser.js';
import type { Config } from '../core/config.js';
import { NO_CHROME, type OwnChrome } from './backend-chrome.js';
import type { Answer, Asked, Fact } from './protocol.js';
import { linkVersion, workIn, workOver } from './link-version.js';
import type { Connection } from './older.js';
import { onTab, tieOn, type AskOptions, type TabCall } from './tied.js';

/** What every backend implements: the calls, and the facts. */
export type Backend = {
  readonly ask: (call: Asked, o?: AskOptions) => Promise<Result<Answer, string>>;
  readonly onFact: (l: (tabId: number, fact: Fact, frame?: number) => void) => () => void;
  /** Detach temporary browser control after a turn, including a cancelled one; never selects or opens a browser. */
  readonly release?: (tabId: number) => Promise<void>;
  /** Where the last call ran, for the line that says so: '' in the user's own browser through the extension,
   *  else the words. A backend that is one Chrome and nothing else — the link itself, a test's — has no word to say. */
  readonly where?: () => string;
  /** Whether the browser the last call ran in reports the files its pages save. Left out: nobody can say. */
  readonly reportsFiles?: () => boolean;
  /** The browser this caller's calls go to now, where its extension is too old to say what an act changed; null where
   *  it can. A backend that is one Chrome and nothing else leaves it out. */
  readonly older?: () => Promise<Result<Connection | null, string>>;
  /** How long calls waited for a browser that went away, so far: no time of the work's own. */
  readonly awayMs?: () => number;
};

/** The caller's question with options: a worker's ask channel, the front's question — or none, for a caller with
 *  no one to ask (a replay at a report), who is then told the ways in. */
type Choose = (what: string, options: readonly string[]) => Promise<string>;

/** The person's browser through its debug door (T44): the backend on it, whether a door is open now (the toggle
 *  on, the port answering), and the checkbox step spelled (`doorStep`) — with the inspect page opened for the
 *  person where `open` is true, which is when the card's answer asked for it. */
type DoorDeps = {
  readonly chrome: OwnChrome;
  readonly open: () => Promise<boolean>;
  readonly step: (o: { readonly open: boolean }) => string;
};

/** The link's own config and save (`clients/browser.ts`): the kept door lives beside the token. */
export type BackendDeps = Pick<BrowserDeps, 'config' | 'save'> & {
  /** The daemon's link to the extension, read at the call; null in a process with none. */
  readonly extension: () => BrowserLink | null;
  /** The daemon's own Chrome; null in a process that keeps none. */
  readonly own: OwnChrome | null;
  /** The person's browser through its door; null in a process that keeps none. */
  readonly door: DoorDeps | null;
  /** How long a browser that went away is waited for; a test's own. */
  readonly backMs?: number;
};

/** Who the caller is: the question it can ask (which of two connected browsers), and the dial it is on. `present`:
 *  somebody typed the line this call serves, so the own window is headed for them on every dial, full-auto too:
 *  headless, they could not sign in by hand. `signal`: the caller's stop — a wait gives up on it. */
export type Caller = { readonly choose: Choose | null; readonly profile: (() => Profile) | null; readonly present?: boolean; readonly signal?: AbortSignal; /** Told while a browser that went away is waited for, and once it is back. */ readonly waiting?: ((said: string) => void) | undefined };

/** The three doors, as `config.json` keeps one. */
export type Door = Exclude<Config['browser']['always'], ''>;

export type Backends = {
  /** The backend for one caller, its card in hand. */
  readonly for: (caller: Caller) => Backend;
  /** `/browser open`: the own Chrome allowed and up. */
  readonly open: () => Promise<Result<string, string>>;
  /** `/browser close`: the own Chrome down; the flag stays. */
  readonly close: () => Promise<string>;
  /** `/browser always <door>`: the one door kept, or '' to ask again; the line says what is kept. */
  readonly always: (door: Door | '') => Promise<string>;
  /** The door kept, for the word on the browser. */
  readonly kept: () => Door | '';
  /** The extension on its socket this moment, when it is plainly the person's browser — the one connected, or the one
   *  they chose — else null: for a call that may ask nothing, wait for nothing and open no window of Briefy's own (a
   *  read the browser tool makes for the chat). */
  readonly now: () => Backend | null;
};

/** How long an extension that asked for the key is given to reach the socket before the question is asked. */
const COMING_MS = 5000;
/** How long a person who said "my browser" is given to load the extension, or tick the box and answer the
 *  browser's "Allow", before the goal gives up: the steps take twenty seconds; a first time, with reading, a few
 *  minutes. The door's "Allow" wait is the same number, in `backend-chrome.ts`. */
export const LOAD_WAIT_MS = 180_000;
const POLL_MS = 100;
const DOOR_POLL_MS = 500;
const MS_PER_S = 1000;
const STOPPED = 'browser: stopped waiting for your browser — the turn was stopped';
/** Where a call ran, for the goal's line: the extension says nothing, the other two say what they are — the own one
 *  with the way to use yours, since nobody was asked. */
export const IN_OWN = "in Briefy's own browser — not your logins · /browser pair says how to use yours";
/** The same for a model whose user Briefy tells itself: a fact to reason from, not a line to repeat. */
export const IN_OWN_TOLD = "in Briefy's own browser, signed in to nothing. The user knows: name it only where a missing sign-in may be why something is not there";
export const IN_DOOR = 'in your browser, over its debug door';
export const KEPT_DOORS: readonly Door[] = ['extension', 'door', 'own'];

/** The checkbox step, spelled (T44): where the box is and what the browser asks after. */
export const doorStep = (browser: string): string => `${browser === '' ? 'in your browser' : `in ${browser}`}, open chrome://inspect/#remote-debugging and tick "Allow remote debugging for this browser instance" — the browser then asks "Allow remote debugging?" once, for Briefy: Allow`;

const backendsOn = (d: BackendDeps): Backends => {
  /** The browser the person picked when Briefy was in more than one; '' before any pick. */
  let chosenBrowser = '';
  const kept = (): Door | '' => d.config().browser.always;
  const connected = (): BrowserLink | null => {
    const ext = d.extension();
    return ext !== null && ext.status().state === 'connected' ? ext : null;
  };
  /** The extension on its socket now, or within `ms` — while the link says one is coming, or for as long as a
   *  person who said "my browser" is given to load it. */
  const extension = async (ms: number, o: { readonly whileComing: boolean; readonly signal?: AbortSignal | undefined }): Promise<BrowserLink | null> => {
    const ext = d.extension();
    if (ext === null) return null;
    const end = Date.now() + ms;
    while (ext.status().state !== 'connected' && (!o.whileComing || ext.coming()) && Date.now() < end && o.signal?.aborted !== true) await sleep(POLL_MS);
    return connected();
  };
  /** The door open now, or within `ms` of a person ticking the box. */
  const door = async (ms: number, signal?: AbortSignal): Promise<DoorDeps | null> => {
    if (d.door === null) return null;
    const end = Date.now() + ms;
    for (;;) {
      if (await d.door.open()) return d.door;
      if (Date.now() >= end || signal?.aborted === true) return null;
      await sleep(DOOR_POLL_MS);
    }
  };
  /** The kept door, else Briefy's own window: nobody is asked (live drive, 2026-12-11). */
  const chosen = (): Door => {
    const k = kept();
    return k === '' ? 'own' : k;
  };
  /** The own Chrome, for a caller allowed it. */
  const ownChrome = (): Result<OwnChrome, string> => (d.own === null ? err(NO_CHROME) : ok(d.own));
  type Picked = { readonly ask: Backend['ask']; readonly at: string; readonly reportsFiles: () => boolean; readonly older?: Connection | null; readonly release?: Backend['release'] };
  const fromExtension = (ext: BrowserLink): Picked => {
    const version = linkVersion(), on = ext.connection();
    return { ask: ext.ask, at: '', reportsFiles: () => on?.downloads === true, older: on?.acts === false ? on : null, release: async (tabId) => {
      // A tab number from an earlier connection must never address its replacement.
      if (version === linkVersion()) await ext.ask({ type: 'press', tabId });
    } };
  };
  /** The person's browser through its door, waited for up to `ms` when the person was just asked to tick. */
  const throughDoor = async (ms: number, signal?: AbortSignal): Promise<Result<Picked, string>> => {
    const at = await door(ms, signal);
    if (at === null) return err(`browser: the debug door did not open within ${String(ms / MS_PER_S)} s — ${d.door?.step({ open: false }) ?? 'no door in this process'}`);
    return ok({ ask: (call, o = {}) => at.chrome.ask(call, o), at: IN_DOOR, reportsFiles: at.chrome.reportsFiles });
  };
  /** The own Chrome for the caller, headless where nobody is asked. */
  const throughOwn = (caller: Caller): Result<Picked, string> => {
    const own = ownChrome();
    if (!own.ok) return own;
    // Headless only where nobody is there to see it: a person who picked it may have to sign in there.
    return ok({ ask: (call, o = {}) => own.value.ask(call, { ...o, headless: caller.profile?.() === 'full-auto' && caller.present !== true }), at: IN_OWN, reportsFiles: own.value.reportsFiles });
  };
  /** The hands after the person's answer, or the kept door: the extension waited for, the door opened and
   *  waited for, or the own Chrome. A person who chose another way after loading the extension anyway gets the
   *  extension too. */
  const afterAnswer = async (caller: Caller, answer: Door): Promise<Result<Picked, string>> => {
    const loaded = await extension(answer === 'extension' ? LOAD_WAIT_MS : 0, { whileComing: false, signal: caller.signal });
    if (caller.signal?.aborted === true) return err(STOPPED);
    if (loaded !== null) return ok(fromExtension(loaded));
    if (answer === 'extension') return err(`browser: the extension did not connect within ${String(LOAD_WAIT_MS / MS_PER_S)} s — /browser pair says what to do`);
    return answer === 'door' ? tickAndWait(caller.signal) : throughOwn(caller);
  };
  /** "One checkbox": the inspect page opened for the person, the door waited for. */
  const tickAndWait = (signal?: AbortSignal): Promise<Result<Picked, string>> => {
    d.door?.step({ open: true });
    return throughDoor(LOAD_WAIT_MS, signal);
  };
  /** Which browser, when Briefy is connected in more than one: one is driven with no word; two or more are the person's
   *  question, asked once and kept while the one chosen stays connected. A caller with nobody to ask gets the one in
   *  front. */
  const whichOf = async (ext: BrowserLink, caller: Caller): Promise<Result<Picked, string>> => {
    const names = ext.browsers();
    if (names.length <= 1 || caller.choose === null || (chosenBrowser !== '' && ext.drive(chosenBrowser))) return ok(fromExtension(ext));
    const said = await caller.choose(`Briefy is connected in ${names.join(' and ')} — which browser should it use? It stays with that one until it closes.`, names);
    if (caller.signal?.aborted === true) return err(STOPPED);
    if (!ext.drive(said)) return err(`browser: which browser was not answered — ${said === '' ? 'no answer' : said}`);
    chosenBrowser = said;
    return ok(fromExtension(ext));
  };
  /** Whether the door is looked at before any question: unless another door is kept. */
  const doorFirst = (): boolean => kept() !== 'extension' && kept() !== 'own';
  /** A caller's tab shut wherever it is: every browser connected or up is asked, none is waited for and none opened —
   *  the picker below may launch one or ask the person for theirs, and every task's end sends a close. */
  const shut = async (call: Asked): Promise<Result<Answer, string>> => {
    let last: Result<Answer, string> = ok({ of: 'error', code: 'no tab', text: 'no browser is open' });
    for (const at of [connected(), d.door?.chrome, d.own]) {
      if (at === null || at === undefined) continue;
      last = await at.ask(call);
      if (last.ok && last.value.of === 'closed') return last;
    }
    return last;
  };
  return {
    for: (caller) => {
      let where = '', reportsFiles = (): boolean => false;
      let release: Backend['release'];
      const stopped = (): boolean => caller.signal?.aborted === true;
      const tie = tieOn({ link: d.extension, say: (said) => caller.waiting?.(said), signal: caller.signal, backMs: d.backMs, returned: () => { const ext = d.extension(); release = ext === null ? undefined : fromExtension(ext).release; } });
      const tied = async (call: TabCall, o: AskOptions): Promise<Result<Answer, string>> => {
        if (call.type === 'snapshot') workIn(call.tabId);
        const got = await tie.ask(call, o);
        return stopped() ? err(STOPPED) : got;
      };
      /** A tab the caller got by its name: where it is, and that work goes on in it. */
      const opened = (call: Asked, got: Result<Answer, string>, from: Picked): void => {
        if (call.type !== 'navigate' || !got.ok || got.value.of !== 'navigate') return;
        if (from.at !== '') { tie.end(); return; }
        tie.begin();
        workIn(got.value.tabId, call.caller);
      };
      /** The hands for one call: the extension, the door, or the own Chrome — and where that is, for the line. */
      const pick = async (): Promise<Result<Picked, string>> => {
        // A door the person kept is their word, used even while the extension is connected (2026-12-12): the settings
        // row said "own window" and the extension answered instead.
        if (kept() === 'own') return throughOwn(caller);
        if (kept() === 'door') return (await door(0, caller.signal)) !== null ? throughDoor(0, caller.signal) : tickAndWait(caller.signal);
        const ext = await extension(COMING_MS, { whileComing: true, signal: caller.signal });
        if (stopped()) return err(STOPPED);
        if (ext !== null) return whichOf(ext, caller);
        // The door open now is the person's browser, signed in as them: before any question (T44).
        if (doorFirst()) {
          const opened = await door(0, caller.signal);
          if (stopped()) return err(STOPPED);
          if (opened !== null) return throughDoor(0, caller.signal);
        }
        return afterAnswer(caller, chosen());
      };
      return {
        ask: async (call, o = {}) => {
          // A queued call or a late connection must not act after its turn was stopped.
          if (stopped()) return err(STOPPED);
          // A tab's number is one browser's own, so only a close by caller is asked of them all.
          if (call.type === 'close' && call.tabId === undefined) return shut(call);
          if (tie.holds() && onTab(call)) return tied(call, o);
          const picked = await pick();
          if (stopped()) return err(STOPPED);
          if (!picked.ok) return picked;
          where = picked.value.at;
          reportsFiles = picked.value.reportsFiles;
          release = picked.value.release;
          const got = await picked.value.ask(call, o);
          opened(call, got, picked.value);
          return got;
        },
        // A no-box press only releases the extension's debugger. CDP backends have nothing to release.
        release: async (tabId) => {
          workOver(tabId);
          await release?.(tabId);
        },
        awayMs: tie.ms,
        onFact: (l) => {
          const offs = [d.extension()?.onFact(l), d.door?.chrome.onFact(l), d.own?.onFact(l)];
          return () => {
            for (const off of offs) off?.();
          };
        },
        where: () => where,
        // What a page saved while the browser was away was reported to nobody.
        reportsFiles: () => !tie.wasAway() && reportsFiles(),
        older: async () => {
          if (stopped()) return err(STOPPED);
          const picked = await pick();
          return picked.ok ? ok(picked.value.older ?? null) : picked;
        },
      };
    },
    open: async () => {
      if (d.own === null) return err(NO_CHROME);
      const up = await d.own.up();
      return up.ok ? ok(`browser: own Chrome up · ${String(d.own.tabs())} tab${d.own.tabs() === 1 ? '' : 's'}`) : up;
    },
    close: async () => {
      if (d.own === null) return 'browser: no own Chrome in this process';
      await d.own.stop();
      return 'browser: own Chrome closed';
    },
    always: async (always) => {
      await d.save({ browser: { ...d.config().browser, always } });
      return always === '' ? "browser: nothing kept — your browser where Briefy is connected in it, else Briefy's own window" : `browser: always ${always === 'extension' ? 'the extension in your browser' : always === 'door' ? 'your browser through its debug door' : "Briefy's own window"} — /browser always off undoes it`;
    },
    kept,
    now: () => {
      const ext = connected();
      if (ext === null) return null;
      const names = ext.browsers();
      return names.length <= 1 || (chosenBrowser !== '' && names.includes(chosenBrowser)) ? { ask: ext.ask, onFact: ext.onFact } : null;
    },
  };
};

let running: Backends | null = null;

/** The daemon's one picker — or null in a process that started none. */
export const browserBackends = (): Backends | null => running;
export const startBackends = (d: BackendDeps): Backends => {
  running = backendsOn(d);
  return running;
};

/** The backend for a caller in this process, or null where there is none: what every reader of `browserLink()`
 *  reads now. */
export const backendFor = (caller: Caller): Backend | null => running?.for(caller) ?? null;
