// The frames of one tab in the daemon's own Chrome (T38): what the extension's `frames.ts` keeps with
// `webNavigation` and per-frame injection, this keeps off the DevTools wire. Every frame of the tab is numbered
// as it is first seen — the top document 0, the rest 1, 2, … for the tab's life — and that number is what the
// wire says (`protocol.ts`: `frame` on a call, on a fact, in a ref). A frame in the tab's own process has its
// isolated world on the tab's session, made by the scripts registered for every new document; a frame in
// another process — a cross-site iframe — is a target of its own, auto-attached with the debugger held, given
// the same scripts and let go, so its world comes the same way on a session of its own. A frame's mirror is
// told its number the first time it is asked anything, and says it up to the document above (`content-mirror.ts`).
import { isRecord, text, type Cdp, type Params } from './cdp.js';
import { POST, WORLD, type Scripts } from './page-scripts.js';

export const TOP = 0;

/** Where a frame's isolated world is: the session it lives on and the context in it. */
export type World = { readonly session: string; readonly context: number };

export type Frames = {
  /** The sessions this tab speaks on: its own and every attached frame target's. */
  readonly sessions: ReadonlySet<string>;
  /** The number of a frame by the wire's id for it; a frame first seen now gets the next. */
  readonly numberOf: (frameId: string) => number;
  /** A frame's world, by number, or null while its document has none. */
  readonly worldOf: (n: number) => World | null;
  /** The frame a context is, by session and context id — where a fact or a step came from. */
  readonly frameOfContext: (session: string, context: number) => number;
  /** Whether the frame shows the browser's own error page, which takes no scripts. */
  readonly isUnreachable: (n: number) => boolean;
  /** When the frame last committed a document, and when it last finished loading one. */
  readonly committedAt: (n: number) => number;
  readonly loadedAt: (n: number) => number;
  /** The frame's mirror told its number, once per document; nothing on a frame with no world yet. */
  readonly named: (n: number, evaluate: (w: World, expression: string) => Promise<unknown>) => Promise<void>;
  /** Every frame with a world now, the top first — what a call may go to. */
  readonly known: () => readonly number[];
  /** How many frames are on their way and not there yet: a frame target attached whose scripts are not in, a
   *  frame that started loading a document and has no world for it. A tree read now would miss them. */
  readonly pending: () => number;
  /** An event off the wire, on any of the tab's sessions. */
  readonly heard: (method: string, p: Params, session: string) => void;
};

type Deps = { readonly cdp: Cdp; readonly scripts: Scripts; readonly session: string; readonly frame: string; readonly routed: (frame: number, url: string) => void };

/** A session made ours — the tab's own, or an adopted frame target's: the page domain on, the binding on the
 *  isolated world, the scripts registered for every document to come and run in the one that is there, the
 *  runtime on, and every frame target below attached as it appears (T38), held until it is scripted the same. */
export const scripted = async (call: (method: string, params?: Params) => Promise<Params>, scripts: Scripts): Promise<void> => {
  await call('Page.enable');
  await call('Runtime.addBinding', { name: POST, executionContextName: WORLD });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: scripts.world, worldName: WORLD, runImmediately: true });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: scripts.main, runImmediately: true });
  await call('Runtime.enable');
  await call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
};

/** A child target's session made a tab of its own kind, and the debugger that held it at start let go. */
const adopt = async (d: Deps, session: string): Promise<void> => {
  const call = (method: string, params: Params = {}): Promise<Params> => d.cdp.call(method, params, session).catch(() => ({}));
  await scripted(call, d.scripts);
  await call('Runtime.runIfWaitingForDebugger');
};

export const createFrames = (d: Deps): Frames => {
  const sessions = new Set<string>([d.session]);
  const numbers = new Map<string, number>([[d.frame, TOP]]);
  const worlds = new Map<number, World>();
  const committed = new Map<number, number>();
  const loaded = new Map<number, number>();
  const namedOnes = new Set<number>();
  /** Frames that started loading a document and have no world for it yet, by the wire's id. */
  const loading = new Set<string>();
  /** Frames showing the browser's own error page — a port nobody answers on: no script goes in there, as none
   *  does in the extension, so the frame has no world here and its iframe says `(closed)`. */
  const unreachable = new Set<string>();
  const numberOf = (frameId: string): number => {
    const known = numbers.get(frameId);
    if (known !== undefined) return known;
    const n = numbers.size;
    numbers.set(frameId, n);
    return n;
  };
  const frameOfContext = (session: string, context: number): number => [...worlds].find(([, w]) => w.session === session && w.context === context)?.[0] ?? TOP;
  /** A context made: ours — named for the world — is a frame's world from here. */
  const made = (c: Params, session: string): void => {
    if (c['name'] !== WORLD || !isRecord(c['auxData']) || typeof c['id'] !== 'number') return;
    const frameId = text(c['auxData']['frameId']);
    loading.delete(frameId);
    if (!unreachable.has(frameId)) worlds.set(numberOf(frameId), { session, context: c['id'] });
  };
  /** A context gone: the frame whose world it was has none. */
  const gone = (context: number, session: string): void => {
    const n = frameOfContext(session, context);
    if (worlds.get(n)?.context === context) worlds.delete(n);
  };
  const contexts = (method: string, p: Params, session: string): void => {
    if (method === 'Runtime.executionContextCreated' && isRecord(p['context'])) made(p['context'], session);
    if (method === 'Runtime.executionContextDestroyed' && typeof p['executionContextId'] === 'number') gone(p['executionContextId'], session);
    if (method === 'Runtime.executionContextsCleared') for (const [n, w] of worlds) if (w.session === session) worlds.delete(n);
  };
  const navigations = (method: string, p: Params): void => {
    if (method === 'Page.frameStartedLoading' && typeof p['frameId'] === 'string') loading.add(p['frameId']);
    if (method === 'Page.frameNavigated' && isRecord(p['frame'])) {
      const frameId = text(p['frame']['id']);
      const n = numberOf(frameId);
      if (typeof p['frame']['unreachableUrl'] === 'string') {
        unreachable.add(frameId);
        loading.delete(frameId);
        worlds.delete(n);
      } else unreachable.delete(frameId);
      committed.set(n, Date.now());
      namedOnes.delete(n);
      d.routed(n, text(p['frame']['unreachableUrl'], text(p['frame']['url'])));
    }
    if (method === 'Page.frameStoppedLoading') loaded.set(numberOf(text(p['frameId'])), Date.now());
    if (method === 'Page.loadEventFired') loaded.set(TOP, Date.now());
  };
  const targets = (method: string, p: Params): void => {
    if (method === 'Target.attachedToTarget' && isRecord(p['targetInfo']) && p['targetInfo']['type'] === 'iframe' && typeof p['sessionId'] === 'string') {
      sessions.add(p['sessionId']);
      void adopt(d, p['sessionId']);
    }
    if (method === 'Target.detachedFromTarget' && typeof p['sessionId'] === 'string') {
      sessions.delete(p['sessionId']);
      for (const [n, w] of worlds) if (w.session === p['sessionId']) worlds.delete(n);
    }
  };
  return {
    sessions,
    numberOf,
    worldOf: (n) => worlds.get(n) ?? null,
    frameOfContext,
    isUnreachable: (n) => [...unreachable].some((frameId) => numbers.get(frameId) === n),
    committedAt: (n) => committed.get(n) ?? 0,
    loadedAt: (n) => loaded.get(n) ?? 0,
    named: async (n, evaluate) => {
      const w = worlds.get(n);
      if (n === TOP || w === undefined || namedOnes.has(n)) return;
      namedOnes.add(n);
      await evaluate(w, `__briefyAsk(${JSON.stringify({ type: 'frame', id: n })})`).catch(() => { namedOnes.delete(n); });
    },
    known: () => [...worlds.keys()].sort((a, b) => a - b),
    pending: () => [...sessions].filter((session) => session !== d.session && ![...worlds.values()].some((w) => w.session === session)).length + [...loading].filter((frameId) => frameId !== d.frame).length,
    heard: (method, p, session) => {
      if (!sessions.has(session)) return;
      contexts(method, p, session);
      navigations(method, p);
      targets(method, p);
    },
  };
};
