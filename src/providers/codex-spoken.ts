// A turn the chat's Codex begins with no line of ours open. The thread keeps one listener for its whole life, so such a
// turn is shown as the CLI's own and its asks are read like any turn's.
import { err, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { GONE, type Notice } from './codex-app.js';
import { HEARD_NOTHING, heardOf, type Heard } from './codex-heard.js';
import type { CodexHarness } from './codex-own.js';
import type { Thread } from './codex-saved.js';
import type { OwnEnd, Provider, Spoken, StreamEvent } from './types.js';

/** The front's listeners for a turn the CLI began itself (`Provider.speaks`, `owns`), once it gave them. */
export type Voices = { spoke: Spoken | null; owned: ((id: string | null) => void) | null };
/** Our turn's id once `turn/start` answered; `ANY` where it answered with none or failed: all it hears is ours, as before. */
const ANY = Symbol('any');
type Mine = { readonly on: (n: Notice) => void; id: string | null | typeof ANY; readonly held: Notice[] };
type Own = { readonly id: string; heard: Heard; words: string; stopped: boolean; readonly end: (e: OwnEnd) => void };
type Answer = Result<Readonly<Record<string, unknown>>, string>;
export type Router = {
  /** Our turn's listener, from before its `turn/start` to its end: its own turn's notices and those of no turn. */
  readonly ours: (on: (n: Notice) => void) => { readonly off: () => void };
  /** Our `turn/start`, sent once no turn of the CLI's own runs (on a busy thread it would steer the line into that turn),
   *  or refused where the line is stopped first. Until it answers, what comes is held: its id says whose turn it is. */
  readonly started: (signal: AbortSignal | undefined, start: () => Promise<Answer>) => Promise<Answer>;
};

/** After Esc, how long the server has to end a turn before it is given up on; at a turn's end, how long the sub-agents
 *  it left running have to stop and say their last usage (`codex-agents.ts`). */
export const DRAIN_MS = 10_000;
const routers = new WeakMap<Thread, Router>();
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const turnIdOf = (n: Notice): string => text(n.params['turnId']) || (isObject(n.params['turn']) ? text(n.params['turn']['id']) : '');
const endOf = (e: StreamEvent | undefined, o: Own): OwnEnd => {
  if (e?.type === 'done') return { words: o.words };
  return e?.type === 'error' && !o.stopped ? { failed: e.message } : { stopped: true };
};
const aborted = (signal?: AbortSignal): Promise<false> => new Promise((settle) => { signal?.addEventListener('abort', () => { settle(false); }, { once: true }); });

/** Where the front hears of a turn the CLI began itself, and the provider's two doors for it. */
export const voicesOf = (): { readonly voices: Voices; readonly heard: Pick<Provider, 'speaks' | 'owns'> } => {
  const voices: Voices = { spoke: null, owned: null };
  return { voices, heard: { speaks: (listener) => { voices.spoke = listener; }, owns: (listener) => { voices.owned = (id) => { listener(id); }; } } };
};

/** The thread's one listener, made with its first turn and ended when the thread is let go or its process goes. */
export const routerOf = (t: Thread, voices: Voices, harness: CodexHarness | null): Router => {
  const known = routers.get(t);
  if (known !== undefined) return known;
  let mine: Mine | null = null, own: Own | null = null, calm = Promise.withResolvers<undefined>();
  calm.resolve(undefined);
  const finish = (e: StreamEvent | undefined): void => {
    if (own === null) return;
    const was = own;
    own = null;
    voices.owned?.(null);
    was.end(endOf(e, was));
    calm.resolve(undefined);
  };
  const opens = (id: string): void => {
    calm = Promise.withResolvers();
    const stop = (): boolean => {
      if (own?.id !== id) return false;
      own.stopped = true;
      void t.server.call('turn/interrupt', { threadId: t.id, turnId: id });
      // A server that does not end it lets the line go after all, as our own turn is given up on (`ABANDONED`).
      setTimeout(() => { if (own?.id === id) finish(undefined); }, DRAIN_MS).unref();
      return true;
    };
    own = { id, heard: HEARD_NOTHING, words: '', stopped: false, end: voices.spoke?.(stop) ?? (() => undefined) };
    voices.owned?.(id);
  };
  const ownStep = (n: Notice, o: Own): void => {
    harness?.observe(n, t.server);
    const step = heardOf(n, o.heard, { turnId: o.id, asked: t.model, before: t.before });
    o.heard = step.heard;
    o.words += step.out.map((e) => (e.type === 'delta' ? e.text : '')).join('');
    if (step.ended) finish(step.out.at(-1));
  };
  /** A notice no turn of ours takes: the start of one of the CLI's own, or a word of the one that runs. */
  const elsewhere = (n: Notice, id: string): void => {
    if (n.method === 'turn/started' && own === null && id !== '') opens(id);
    else if (own !== null && id === '') ownStep(n, own);
  };
  /** Ours once its id is known, held until then. */
  const toMine = (n: Notice, id: string): void => {
    if (mine === null) elsewhere(n, id);
    else if (mine.id === null) mine.held.push(n);
    else if (mine.id === ANY || id === '' || id === mine.id || n.method === GONE) mine.on(n);
    else elsewhere(n, id);
  };
  const route = (n: Notice): void => {
    const id = turnIdOf(n), gone = n.method === GONE;
    if (gone) routers.delete(t);
    if (own !== null && (id === own.id || gone)) ownStep(n, own);
    if (own?.id !== id || gone) toMine(n, id);
  };
  const off = t.server.listen(t.id, route), was = t.unasked;
  t.unasked = () => { was?.(); off(); routers.delete(t); finish({ type: 'error', message: 'the chat let go of its Codex thread' }); };
  const release = (m: Mine): void => { if (mine === m) mine = null; m.held.splice(0).forEach(route); };
  const router: Router = {
    ours: (on) => {
      const m: Mine = { on, id: null, held: [] };
      mine = m;
      // What came before a `turn/start` that was never sent is ours, as all of it was.
      return { off: () => { if (m.id === null) m.held.splice(0).forEach(on); release(m); } };
    },
    started: async (signal, start) => {
      const m = mine, quiet = signal?.aborted === true ? false : await Promise.race([calm.promise.then(() => true), aborted(signal)]);
      if (!quiet) { if (m !== null) release(m); return err('interrupted'); }
      const answer = await start(), id = answer.ok && isObject(answer.value['turn']) ? text(answer.value['turn']['id']) : '';
      if (m !== null) { m.id = id === '' ? ANY : id; m.held.splice(0).forEach(route); }
      return answer;
    },
  };
  routers.set(t, router);
  return router;
};
