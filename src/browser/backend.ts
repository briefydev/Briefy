// The backend a browser call runs on (T11, T44): the interface all three implement, and the one rule that picks.
// The interface is the wire's calls — `snapshot` · `get_text` · `navigate` · `run` · `capture` — under one `ask`,
// and the facts a tab pushes under `onFact`; the extension in the user's Chrome (`clients/browser.ts`) answers
// them over its socket, the user's own browser through its debug door and the daemon's own Chrome
// (`backend-chrome.ts`) over the DevTools wire, and the driver, the reader, the goals and the replay above hold a
// `Backend` and never know which. The rule, in order: the extension when it is paired and on its socket — or on
// its way there (T33: it asked for the key and is a moment from the socket; waited for, a few seconds at most);
// the door when its toggle is on (T44: the person ticked "Allow remote debugging for this browser instance" at
// `chrome://inspect`, and their browser answers on the port it wrote — signed in as them, no extension); else
// **whose browser is the person's question** (T33 reopened, 2026-09-20: the own Chrome had opened without a word
// on a full-auto repo, and a goal ran signed in to nothing while the person was never shown the one load step).
// The question is asked through the caller's own channel with three answers — my browser, by loading the
// extension (the page is open, the steps are on the card, the goal waits for it to connect); my browser, by one
// checkbox (the inspect page is open, the tick is spelled, the browser's own "Allow" is named; the goal waits
// for the door); or Briefy's own window, signed in to nothing, for this daemon's life — and it is a question,
// not a permission: no dial takes it, and nothing on the card is kept. `/browser always extension|door|own` is
// the one keeper (`config.json browser.always`). A full-auto caller with nobody to ask gets the door when it is
// open, else the own Chrome headless for that run, kept nowhere. `/browser open` allows the own Chrome for this
// daemon's life. Every backend says where it ran, so a goal's line can. One picker per process, as there is one
// link.
import { err, ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { Profile } from '../harness/modes.js';
import type { BrowserDeps, BrowserLink } from '../clients/browser.js';
import type { Config } from '../core/config.js';
import type { OwnChrome } from './backend-chrome.js';
import type { Answer, Asked, Fact } from './protocol.js';
import { aheadVersion } from './preopened.js';

/** What every backend implements: the calls, and the facts. */
export type Backend = {
  readonly ask: (call: Asked, o?: { readonly extraMs?: number }) => Promise<Result<Answer, string>>;
  readonly onFact: (l: (tabId: number, fact: Fact, frame?: number) => void) => () => void;
  /** Detach temporary browser control after a turn, including a cancelled one; never selects or opens a browser. */
  readonly release?: (tabId: number) => Promise<void>;
  /** Where the last call ran, for the line that says so: '' in the user's own browser through the extension,
   *  else the words. A backend that is one Chrome and nothing else — the link itself, a test's — has no word to say. */
  readonly where?: () => string;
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
};

/** Who the caller is: the question it can ask, and the dial it is on — headless where nobody is asked. `present`:
 *  somebody typed the line this call serves, so whose browser is theirs to say on every dial, full-auto too — the
 *  dial is how much a *worker* may do alone, not a licence to open a window signed in to nothing under a person's
 *  nose (2026-09-23 23:27: the owner moved to full-auto mid-conversation and the next read ran in the own Chrome,
 *  headless, where "sign in manually" could not be done). `signal`: the caller's stop — a wait gives up on it. */
export type Caller = { readonly choose: Choose | null; readonly profile: (() => Profile) | null; readonly present?: boolean; readonly signal?: AbortSignal };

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
   *  page loaded ahead of its goal, `preopened.ts`). */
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
/** The three answers, as the card offers them. */
export const MINE_EXTENSION = 'my browser — load the extension';
export const MINE_DOOR = 'my browser — one checkbox';
export const OWN_NOW = "Briefy's own window";
/** Where a call ran, for the goal's line: the extension says nothing, the other two say what they are. */
export const IN_OWN = "in Briefy's own browser — not your logins";
export const IN_DOOR = 'in your browser, over its debug door';
export const KEPT_DOORS: readonly Door[] = ['extension', 'door', 'own'];

/** The checkbox step, spelled (T44): where the box is and what the browser asks after. */
export const doorStep = (browser: string): string => `${browser === '' ? 'in your browser' : `in ${browser}`}, open chrome://inspect/#remote-debugging and tick "Allow remote debugging for this browser instance" — the browser then asks "Allow remote debugging?" once, for Briefy: Allow`;

/** The question, with the load step the link spells (the extensions page opened, the three steps), the checkbox
 *  step, and what each answer means, on the card itself: a person who has never heard of Developer mode is told
 *  where it is. */
const question = (load: string, tick: string): string => [
  load,
  ...(tick === '' ? [] : [`Or one checkbox: ${tick}.`]),
  'Or Briefy can open a browser of its own — a fresh window, signed in to nothing.',
  `${MINE_EXTENSION} — Briefy waits while you load it (up to three minutes), then runs there, signed in as you`,
  ...(tick === '' ? [] : [`${MINE_DOOR} — the inspect page opens for you; Briefy waits for the tick and the Allow (up to three minutes), then runs in your browser, signed in as you, no extension`]),
  `${OWN_NOW} — Briefy's own window, for as long as this daemon runs; /browser always keeps one of the three`,
].join('\n\n');

const backendsOn = (d: BackendDeps): Backends => {
  /** The own Chrome allowed for this daemon's life: "Briefy's own window" on the card, or `/browser open`. */
  let allowedNow = false;
  /** The browser the person picked when Briefy was in more than one; '' before any pick. */
  let chosenBrowser = '';
  const kept = (): Door | '' => d.config().browser.always;
  const allowed = (): boolean => allowedNow || kept() === 'own';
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
  /** The link's line on what to do: the load step, or where there is no link, the words for a process with none.
   *  Spelled only — the card is the one place the page is opened for the person (`open`), because a line that
   *  says why a goal failed is read by nobody who can act on it: a full-auto run, a worker's ask, a replay. */
  const step = (o: { readonly open?: boolean } = {}): string => d.extension()?.pair(o) ?? 'browser: no extension link in this process';
  /** The ways in, for a caller with nobody to ask. */
  const waysIn = (): string => `${step()}${d.door === null ? '' : ` — or ${d.door.step({ open: false })}`} — or /browser open lets Briefy open a browser of its own`;
  /** The person's answer, or the way with nobody there to answer: a full-auto caller gets the own Chrome
   *  headless for this run and it is kept nowhere; a caller with no channel is told the ways in. */
  const chosen = async (caller: Caller): Promise<Result<Door, string>> => {
    const k = kept();
    if (k !== '') return ok(k);
    if (allowed() || (caller.profile?.() === 'full-auto' && caller.present !== true)) return ok('own');
    return caller.choose === null ? err(waysIn()) : asked(caller.choose, caller.signal);
  };
  /** The card asked, and its answer read as a door; "Briefy's own window" allows the own Chrome for this daemon's life. */
  const asked = async (choose: Choose, signal?: AbortSignal): Promise<Result<Door, string>> => {
    const answers = [MINE_EXTENSION, ...(d.door === null ? [] : [MINE_DOOR]), OWN_NOW];
    const said = await choose(question(step({ open: true }), d.door === null ? '' : d.door.step({ open: false })), answers);
    if (signal?.aborted === true) return err(STOPPED);
    if (said === OWN_NOW) allowedNow = true;
    // A card taken down, or words that are none of the three, is no answer: nothing opens (the own Chrome was
    // what everything that was not the extension or the door fell to).
    if (!answers.includes(said)) return err(`browser: whose browser was not answered — ${said === '' ? 'no answer' : said}`);
    return ok(said === MINE_EXTENSION ? 'extension' : said === MINE_DOOR ? 'door' : 'own');
  };
  /** The own Chrome, for a caller allowed it. */
  const ownChrome = (): Result<OwnChrome, string> => (d.own === null ? err(`browser: no Chrome on this machine to open — ${step()}`) : ok(d.own));
  type Picked = { readonly ask: Backend['ask']; readonly at: string; readonly release?: Backend['release'] };
  const fromExtension = (ext: BrowserLink): Picked => {
    const version = aheadVersion();
    return { ask: ext.ask, at: '', release: async (tabId) => {
      // A tab number from an earlier connection must never address its replacement.
      if (version === aheadVersion()) await ext.ask({ type: 'press', tabId });
    } };
  };
  /** The person's browser through its door, waited for up to `ms` when the person was just asked to tick. */
  const throughDoor = async (ms: number, signal?: AbortSignal): Promise<Result<Picked, string>> => {
    const at = await door(ms, signal);
    if (at === null) return err(`browser: the debug door did not open within ${String(ms / MS_PER_S)} s — ${d.door?.step({ open: false }) ?? 'no door in this process'}`);
    return ok({ ask: (call, o = {}) => at.chrome.ask(call, o), at: IN_DOOR });
  };
  /** The own Chrome for the caller, headless where nobody is asked. */
  const throughOwn = (caller: Caller): Result<Picked, string> => {
    const own = ownChrome();
    if (!own.ok) return own;
    // Headless only where nobody is there to see it: a person who picked it may have to sign in there.
    return ok({ ask: (call, o = {}) => own.value.ask(call, { ...o, headless: caller.profile?.() === 'full-auto' && caller.present !== true }), at: IN_OWN });
  };
  /** The hands after the person's answer, or the kept door: the extension waited for, the door opened and
   *  waited for, or the own Chrome. A person who chose another way after loading the extension anyway gets the
   *  extension too. */
  const afterAnswer = async (caller: Caller, answer: Door): Promise<Result<Picked, string>> => {
    const loaded = await extension(answer === 'extension' ? LOAD_WAIT_MS : 0, { whileComing: false, signal: caller.signal });
    if (caller.signal?.aborted === true) return err(STOPPED);
    if (loaded !== null) return ok(fromExtension(loaded));
    if (answer === 'extension') return err(`browser: the extension did not connect within ${String(LOAD_WAIT_MS / MS_PER_S)} s — ${step()}`);
    return answer === 'door' ? tickAndWait(caller.signal) : throughOwn(caller);
  };
  /** "One checkbox": the inspect page opened for the person, the door waited for. */
  const tickAndWait = (signal?: AbortSignal): Promise<Result<Picked, string>> => {
    d.door?.step({ open: true });
    return throughDoor(LOAD_WAIT_MS, signal);
  };
  /** Which browser, when Briefy is connected in more than one (2026-09-24, the owner: "if the user is using more
   *  than one browser, it should ask which to connect … if one, there is no confusion"): one is driven with no
   *  word; two or more are the person's question, asked once and kept while the one chosen stays connected. A
   *  caller with nobody to ask gets the one in front. */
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
  return {
    for: (caller) => {
      let where = '';
      let release: Backend['release'];
      const stopped = (): boolean => caller.signal?.aborted === true;
      /** The hands for one call: the extension, the door, or the own Chrome — and where that is, for the line. */
      const pick = async (): Promise<Result<Picked, string>> => {
        const ext = await extension(COMING_MS, { whileComing: true, signal: caller.signal });
        if (stopped()) return err(STOPPED);
        if (ext !== null) return whichOf(ext, caller);
        // The door open now is the person's browser, signed in as them: before any question (T44).
        if (doorFirst()) {
          const opened = await door(0, caller.signal);
          if (stopped()) return err(STOPPED);
          if (opened !== null) return throughDoor(0, caller.signal);
        }
        const answer = await chosen(caller);
        return answer.ok ? afterAnswer(caller, answer.value) : answer;
      };
      return {
        ask: async (call, o = {}) => {
          // A queued call or a late connection must not act after its turn was stopped.
          if (stopped()) return err(STOPPED);
          const picked = await pick();
          if (stopped()) return err(STOPPED);
          if (!picked.ok) return picked;
          where = picked.value.at;
          release = picked.value.release;
          return picked.value.ask(call, o);
        },
        // A no-box press only releases the extension's debugger. CDP backends have nothing to release.
        release: async (tabId) => { await release?.(tabId); },
        onFact: (l) => {
          const offs = [d.extension()?.onFact(l), d.door?.chrome.onFact(l), d.own?.onFact(l)];
          return () => {
            for (const off of offs) off?.();
          };
        },
        where: () => where,
      };
    },
    open: async () => {
      if (d.own === null) return err(`browser: no Chrome on this machine to open — ${step()}`);
      allowedNow = true;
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
      return always === '' ? 'browser: nothing kept — whose browser is asked again' : `browser: always ${always === 'extension' ? 'the extension in your browser' : always === 'door' ? 'your browser through its debug door' : "Briefy's own window"} — /browser always off asks again`;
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
