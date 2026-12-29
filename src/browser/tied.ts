// The browser a goal's tab is in, held on to: its extension may be started anew at any moment, and the tab stays. A look
// waits for that browser and is asked again; an act is never waited with nor sent twice, and goes out only on the
// connection its page was last read on, since the page may have gone elsewhere meanwhile.
import { err, ok, type Result } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { BrowserLink } from '../clients/browser.js';
import type { Connection } from './older.js';
import type { Answer, Asked } from './protocol.js';

/** A little over the half minute after which the extension's own alarm starts it at the latest. */
const BACK_MS = 35_000;
const POLL_MS = 100;
const MS_PER_S = 1000;

export type TabCall = Extract<Asked, { readonly tabId: number }> | (Extract<Asked, { type: 'navigate' }> & { readonly tabId: number });
/** `looks`: the caller's word that a call only asks, where its kind does not say so: a question to the page. */
export type AskOptions = { readonly extraMs?: number; readonly looks?: boolean };
type TieDeps = {
  readonly link: () => Pick<BrowserLink, 'connection' | 'browsers' | 'drive' | 'ask'> | null;
  /** Told that a wait begins, and that it is over. */
  readonly say: (said: string) => void;
  /** The tab was found again, on another connection. */
  readonly returned: () => void;
  readonly signal: AbortSignal | undefined;
  readonly backMs?: number | undefined;
};
export type Tie = {
  /** The browser driven now is the one the tab was opened in. */
  readonly begin: () => void;
  /** The tab is in no browser with the extension. */
  readonly end: () => void;
  readonly holds: () => boolean;
  /** One call on the tab. */
  readonly ask: (call: TabCall, o: AskOptions) => Promise<Result<Answer, string>>;
  /** How long the browser was waited for so far. */
  readonly ms: () => number;
  /** Whether it was gone at any time, for however short. */
  readonly wasAway: () => boolean;
};

/** A call on a tab by its number: one browser's own. */
export const onTab = (call: Asked): call is TabCall => 'tabId' in call && call.tabId !== undefined && call.type !== 'close' && call.type !== 'record';
/** A call that changes nothing, so it may be asked twice. */
const isLook = (call: TabCall): boolean => call.type === 'snapshot' || call.type === 'get_text' || call.type === 'capture' || (call.type === 'run' && call.steps.every((s) => s.step === 'wait' || s.step === 'expect'));
/** The read that says where the tab is. */
const saysWhere = (call: TabCall, got: Result<Answer, string>): boolean => call.type === 'snapshot' && call.whole === true && call.frame === undefined && call.find === undefined && got.ok && got.value.of === 'snapshot';
/** An act that was not sent: a page's step says so in the page's own answer, which tells it from one that may have run. */
const unsent = (call: TabCall, why: string): Result<Answer, string> => (call.type === 'run' ? ok({ of: 'run', done: 0, error: `step 1 ${call.steps[0]?.step ?? 'run'}: ${why}`, facts: [] }) : err(`browser: ${why}`));

export const tieOn = ({ link, say, returned, signal, backMs = BACK_MS }: TieDeps): Tie => {
  /** `on`: the connection the tab was last found on. `read`: the one its page was last read on. */
  let on: Connection | null = null, read: Connection | null = null, lost: string | null = null, ms = 0, wasAway = false;
  /** The connection of the tab's browser now: that one is driven where another was brought to the front or came first. */
  const current = (): Connection | null => {
    const at = link(), now = at?.connection() ?? null;
    if (at === null || on === null || now === on) return now;
    if (now?.browser !== on.browser && !(at.browsers().includes(on.browser) && at.drive(on.browser))) return null;
    return at.connection();
  };
  const awaited = async (): Promise<Connection | null> => {
    const from = Date.now();
    let now = current();
    while (now === null && Date.now() - from < backMs && signal?.aborted !== true) {
      await sleep(POLL_MS);
      now = current();
    }
    ms += Date.now() - from;
    return now;
  };
  /** Nothing once the tab is there to be looked at, else why it is not. The wait is made once for each loss. */
  const back = async (was: Connection, tabId: number): Promise<string | null> => {
    if (lost !== null || current() === was) return lost;
    const name = was.browser === '' ? 'the browser' : was.browser;
    say(`waiting for ${name} to come back`);
    const now = await awaited();
    if (now === was) return null;
    wasAway = true;
    if (now === null) lost = signal?.aborted === true ? 'the turn was stopped' : `${name} did not come back within ${String(backMs / MS_PER_S)} s`;
    else if (!now.ours.includes(tabId)) lost = `${name} came back, but its tab is no longer known as one of Briefy's`;
    else {
      on = now;
      returned();
      say(`${name} is back`);
    }
    return lost;
  };
  const isCut = (from: Connection | null): boolean => signal?.aborted !== true && current() !== from;
  const looked = async (call: TabCall, o: AskOptions, isLast = false): Promise<Result<Answer, string>> => {
    const at = link();
    if (at === null || on === null) return err('browser: no link in this process');
    const why = await back(on, call.tabId), from = on;
    if (why !== null) return err(`browser: ${why}`);
    const got = await at.ask(call, o);
    if (!got.ok && !isLast && isCut(from)) return looked(call, o, true);
    if (saysWhere(call, got)) read = from;
    return got;
  };
  return {
    begin: () => { on = link()?.connection() ?? null; [read, lost] = [on, null]; },
    end: () => { on = null; },
    holds: () => on !== null,
    ask: (call, o) => {
      if (o.looks === true || isLook(call)) return looked(call, o);
      const at = link();
      return at !== null && read !== null && current() === read ? at.ask(call, o) : Promise.resolve(unsent(call, 'the browser went away before this, so it was not sent'));
    },
    ms: () => ms, wasAway: () => wasAway,
  };
};
