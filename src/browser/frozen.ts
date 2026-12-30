// A page that answers nothing: a script keeps it busy without a pause, and every call on its tab waits its whole time.
// Once a call was not answered, the page is asked something that needs no program of ours; where that is not answered
// either, what runs in the page is ended, and where that does not help or a browser does not allow it Briefy closes its tab, so that the next goal or
// read gets one that works. It sits below a goal's stop, which lets go of a call and leaves the page as it is.
import { err, type Result } from '../core/result.js';
import { within } from '../core/time.js';
import type { OwnChrome } from './backend-chrome.js';
import { isUnanswered } from './calls.js';
import { CALL_TIMEOUT_MS, type Answer, type Asked } from './protocol.js';

/** How long a page that is only slow gets for a question that needs nothing of it. */
const ANSWER_MS = 5000;
/** How long a page a call is still out on gets for a question its own scripts answer, which attaches no debugger. */
const WORDS_MS = 2000;
const ENDED = 'the page was kept busy without a pause and answered nothing, so what ran in it was ended where it stood: what it did before that stays';
const CLOSED = 'the page was kept busy without a pause and answered nothing, so its tab was closed: what it did before that stays';
const STUCK = 'the page is kept busy without a pause and answers nothing, and its tab could not be closed';
/** Whether a call failed because its page was frozen: a program that ran in it is over. */
export const isThawed = (error: string): boolean => error === ENDED || error === CLOSED || error === STUCK;

type Said = Result<Answer, string>;
/** `slow`: the page answers after all, or nothing is known of it. `unboxed`: a native dialog stood in it, and was dismissed. */
type State = 'slow' | 'unboxed' | 'ended' | 'closed' | 'stuck';
const WORDS: Partial<Record<State, string>> = { ended: ENDED, closed: CLOSED, stuck: STUCK };
/** A tab let go of at a goal's end: the browser answers it, not the page. The next goal may start before it did. */
const letsGo = (call: Asked): boolean => call.type === 'press' && call.box === undefined;
/** The tab whose page a call waits on; none for one that leaves the page, lets go of it or shuts it. */
const waitedOn = (call: Asked): number | undefined => ('tabId' in call && call.type !== 'close' && !letsGo(call) ? call.tabId : undefined);
/** Nothing came in time, from the browser or from a page it could not take hold of. */
const isSilent = (got: Said): boolean => (got.ok ? got.value.of === 'error' && got.value.code === 'no answer' : isUnanswered(got.error));
/** What a question says of the page. `nothing`: it was turned down before it got there, by another tool on the tab for one. */
type Heard = 'answer' | 'silence' | 'nothing';
const heardIn = (got: Said): Heard => {
  if (isSilent(got)) return 'silence';
  return got.ok && (got.value.of === 'cdp' || (got.value.of === 'error' && got.value.code === 'cdp')) ? 'answer' : 'nothing';
};
/** Reading again changes nothing in the page. */
const onlyReads = ({ type }: Asked): boolean => type === 'snapshot' || type === 'get_text';
/** A browser's calls, none of which leaves a frozen page behind. */
export const thawing = (ask: OwnChrome['ask']): OwnChrome['ask'] => {
  /** Each caller's tab: a call that names none lands in it. */
  const tabs = new Map<string, number>(), under = new Map<number, Promise<State>>(), closed = new Set<number>();
  /** Calls still out on a tab: one that a stop let go of is among them. */
  const out = new Map<number, number>();
  /** Tabs let go of since a call was last sent to them: nobody is left to drop what a question attaches there. */
  const free = new Set<number>();
  const counted = async (tabId: number, go: () => Promise<Said>): Promise<Said> => {
    out.set(tabId, (out.get(tabId) ?? 0) + 1);
    return go().finally(() => {
      const left = (out.get(tabId) ?? 1) - 1;
      if (left === 0) out.delete(tabId);
      else out.set(tabId, left);
    });
  };
  const brief = (call: Asked): Promise<Said> => ask(call, { extraMs: ANSWER_MS - CALL_TIMEOUT_MS });
  const command = (tabId: number, method: string, params: Record<string, unknown> = {}): Promise<Said> => brief({ type: 'cdp', tabId, method, params });
  /** Whether a page answers without the debugger, whose bar would else stand over the user's browser for a whole goal. */
  const speaks = async (tabId: number): Promise<boolean> => {
    const got = await ask({ type: 'get_text', tabId }, { extraMs: WORDS_MS - CALL_TIMEOUT_MS });
    return got.ok && got.value.of === 'get_text';
  };
  const answers = async (tabId: number): Promise<Heard> => heardIn(await command(tabId, 'Runtime.evaluate', { expression: '0' }));
  const shut = async (tabId: number): Promise<State> => {
    const close = (): Promise<Said> => brief({ type: 'close', tabId }), first = await close();
    if (first.ok) return first.value.of === 'closed' ? 'closed' : 'stuck';
    // A browser may close a frozen tab and never say so: asked again, it knows.
    return isSilent(await close()) ? 'stuck' : 'closed';
  };
  const thaw = async (tabId: number): Promise<State> => {
    if ((await answers(tabId)) !== 'silence') return 'slow';
    // A page behind a dialog that nobody heard answers nothing either. The browser says whether one stands there.
    const box = await command(tabId, 'Page.handleJavaScriptDialog', { accept: false });
    if (box.ok && box.value.of === 'cdp') return 'unboxed';
    const [, again] = await Promise.all([command(tabId, 'Runtime.terminateExecution'), answers(tabId)]);
    if (again !== 'silence') return again === 'answer' ? 'ended' : 'slow';
    const state = await shut(tabId);
    if (state === 'closed') closed.add(tabId);
    return state;
  };
  /** What the debugger's question attached is let go of where the tab was let go of meanwhile: nobody else would. */
  const released = async (tabId: number, state: State): Promise<State> => {
    if (free.has(tabId) && state !== 'closed') await brief({ type: 'press', tabId });
    return state;
  };
  /** What became of a page that may be frozen. Two calls on one tab share it. */
  const thawed = (tabId: number): Promise<State> => {
    const now = under.get(tabId) ?? thaw(tabId).then((state) => released(tabId, state)).finally(() => { under.delete(tabId); });
    under.set(tabId, now);
    return now;
  };
  /** Whether a caller's tab had to go. Asked before the page is left where a call is still out on it: a browser may say
   *  at once that it goes, and never get there. */
  const lost = async (tabId: number, going: () => Promise<Said>): Promise<boolean> => {
    if (out.has(tabId) && !(await speaks(tabId)) && (await thawed(tabId)) === 'closed') return true;
    return (await within(going(), ANSWER_MS)) === null && (await thawed(tabId)) === 'closed';
  };
  const navigated = async (call: Extract<Asked, { type: 'navigate' }>, go: () => Promise<Said>): Promise<Said> => {
    const caller = call.caller ?? '', tabId = call.tabId ?? tabs.get(caller);
    if (tabId !== undefined) free.delete(tabId);
    let gone: Promise<Said> | undefined;
    const going = (): Promise<Said> => (gone ??= go());
    if (tabId !== undefined && (await lost(tabId, going))) {
      if (call.tabId !== undefined) return err(CLOSED);
      gone = undefined;
    }
    const got = await going();
    if (call.tabId === undefined && got.ok && got.value.of === 'navigate') tabs.set(caller, got.value.tabId);
    return got;
  };
  const waited = async (call: Asked, go: () => Promise<Said>): Promise<Said> => {
    const tabId = waitedOn(call);
    if (tabId === undefined) return go();
    free.delete(tabId);
    const got = await counted(tabId, go);
    if (!isSilent(got)) return got;
    const state = await thawed(tabId), why = WORDS[state];
    if (onlyReads(call) && (state === 'ended' || state === 'unboxed')) return go();
    return why === undefined ? got : err(why);
  };
  return (call, o) => {
    // What the tab was closed for, rather than that there is none.
    if ('tabId' in call && call.tabId !== undefined && closed.has(call.tabId)) return Promise.resolve(err(CLOSED));
    const go = (): Promise<Said> => ask(call, o);
    if (call.type === 'press' && letsGo(call)) free.add(call.tabId);
    if (call.type === 'navigate') return navigated(call, go);
    if (call.type === 'close' && call.caller !== undefined) tabs.delete(call.caller);
    return waited(call, go);
  };
};
