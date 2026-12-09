// A session is kept ahead for the supervisor alone: its takes are handed the one kept, a take on any other candidate
// opens at the call and closes nothing, and a role that moves takes its kept session with it.
import { describe, expect, it, vi } from 'vitest';
import { createAsides, pooled, spend, type Sealed } from './aside.js';
import { goalId, isGoalId } from './goal-doors.js';
import { KEYS } from '../providers/keys.js';
import { tryCatch } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { ChatRequest, Provider, StreamEvent } from '../providers/types.js';
import { createCancellation } from '../core/abort.js';

/** The rejections `run` left unhandled, read a tick after it ends — each one a Node process ended (aside-tail row 2,
 *  §25.99 row 6). */
const unhandledBy = async (run: () => Promise<void>): Promise<readonly unknown[]> => {
  const unhandled: unknown[] = [];
  const heard = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', heard);
  try {
    await run();
    await sleep(20);
    return unhandled;
  } finally {
    process.off('unhandledRejection', heard);
  }
};

const opener = (log: string[]): ((id: string) => Sealed) => {
  let n = 0;
  return (id) => ({
    id,
    open: (): Provider => {
      n += 1;
      const name = `${id}#${String(n)}`;
      log.push(`open ${name}`);
      return { id: 'openai', toolMode: 'none', keepsHistory: true, stream: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true as const, value: undefined }) }) }), close: () => Promise.resolve(void log.push(`close ${name}`)) };
    },
  });
};

/** Asides whose supervisor is always `sup`, and the log of every session they open and close. */
const onSup = (): { readonly log: string[]; readonly sealed: (id: string) => Sealed; readonly asides: ReturnType<typeof createAsides> } => {
  const log: string[] = [];
  const sealed = opener(log);
  return { log, sealed, asides: createAsides(() => [sealed('sup')]) };
};

describe('createAsides', () => {
  // R20 pass 8 (aside filed): one slot followed whichever candidate called last, so the answerer on the supervisor
  // and the compiler on a cheaper rung closed each other's ready session — four calls opened eight sessions, handed
  // every one of them cold, and closed three nobody took.
  it('hands every take a session nobody else was handed, and two callers on two candidates close nothing of each other’s', async () => {
    const log: string[] = [];
    const sealed = opener(log);
    const [sup, rung] = [sealed('sup'), sealed('rung')];
    const asides = createAsides(() => [sup]);
    asides.hold();
    const handed = [sup, rung, sup, rung].map((who) => {
      log.push(`take ${who.id}`);
      return asides.take(who);
    });
    expect(new Set(handed).size).toBe(4);
    await asides.close();
    expect(log).toEqual(['open sup#1', 'take sup', 'open sup#2', 'take rung', 'open rung#3', 'take sup', 'open sup#4', 'take rung', 'open rung#5', 'close sup#4']);
  });

  // Merge review of bun-aside: a take on a ladder rung opened the supervisor's session ahead even where no worker had
  // started and the supervisor was never called — an idle process the lifecycle gives only a started worker or a
  // supervisor's own call.
  it('keeps nothing ahead for the supervisor when only a rung is called', () => {
    const { log, sealed, asides } = onSup();
    asides.take(sealed('rung'));
    expect(log).toEqual(['open rung#1']);
  });

  // R20 pass 8 (aside filed, row 4): a take after close kept a session ahead that nothing was left to close.
  it('opens nothing once closed, whatever asks: a take is refused, and a start or a switch keeps nothing', async () => {
    const { log, sealed, asides } = onSup();
    asides.hold();
    await asides.close();
    asides.hold();
    asides.follow();
    expect([asides.take(sealed('sup')), asides.take(sealed('rung'))]).toEqual([null, null]);
    expect(log).toEqual(['open sup#1', 'close sup#1']);
  });

  it('closes the session kept for a model that left the supervisor’s role, and keeps none where no model can hold it', () => {
    const log: string[] = [];
    const sealed = opener(log);
    let held: Sealed | null = sealed('sup');
    const asides = createAsides(() => (held === null ? [] : [held]));
    // A role that moves before anything was kept opens nothing: only a started worker or a call opens ahead.
    asides.follow();
    asides.hold();
    asides.hold();
    held = sealed('other');
    asides.follow();
    held = null;
    asides.take(sealed('rung'));
    asides.follow();
    expect(log).toEqual(['open sup#1', 'close sup#1', 'open other#2', 'close other#2', 'open rung#3']);
  });

  // aside-tail row 1: a repo that left briefy kept its supervisor's session open — a vendor CLI's process for a repo
  // nobody works in. Letting go is not `close`: a client may still stand in the repo, and a worker it starts there
  // is what keeps a session ahead again.
  it('lets go of the kept session when its repo leaves, keeps none on a switch, and keeps one again for a started worker', () => {
    const { log, sealed, asides } = onSup();
    asides.hold();
    asides.release();
    asides.follow();
    asides.hold();
    expect(asides.take(sealed('sup'))).not.toBeNull();
    expect(log).toEqual(['open sup#1', 'close sup#1', 'open sup#2', 'open sup#3']);
  });

  // Browser speed (2026-10-05): a goal's validator ran on the quickest model and opened its CLI cold inside the goal,
  // every goal. Once held, the quick door keeps a session ahead beside the supervisor's, and neither closes the other's.
  it('keeps one session ahead for each held candidate, and closes only the one whose candidate is no longer held', async () => {
    const log: string[] = [];
    const sealed = opener(log);
    const [sup, quick] = [sealed('sup'), sealed('quick')];
    let held: readonly Sealed[] = [sup];
    const asides = createAsides(() => held);
    asides.take(sup);
    held = [sup, quick];
    asides.take(sup);
    log.push('take quick');
    asides.take(quick);
    held = [sup];
    asides.follow();
    await asides.close();
    expect(log).toEqual(['open sup#1', 'open sup#2', 'open quick#3', 'open sup#4', 'take quick', 'open quick#5', 'close quick#5', 'close sup#4']);
  });

  it('keeps one session for a candidate held twice — the quick door that is the supervisor', () => {
    const { log, sealed } = onSup();
    const asides = createAsides(() => [sealed('sup'), sealed('sup')]);
    asides.hold();
    expect(log).toEqual(['open sup#1']);
  });

  it('two pools as one: a take goes to the pool its id is in, a started worker holds the front’s alone, and both close', async () => {
    const log: string[] = [];
    const sealed = opener(log);
    const both = pooled(createAsides(() => [sealed('sup')]), createAsides(() => [sealed('sup#goal')]), (id) => id.endsWith('#goal'));
    both.hold();
    log.push('take goal');
    both.take(sealed('sup#goal'));
    await both.close();
    expect(log).toEqual(['open sup#1', 'take goal', 'open sup#goal#2', 'open sup#goal#3', 'close sup#1', 'close sup#goal#3']);
  });

  // §25.99 row 6 (aside-tail R20 N5): `release` and `hold` `void`ed the kept session's close, so a close that rejects
  // rejected into nobody — an unhandled rejection, which ends the daemon — and `close` let it out of a shutdown that
  // still had the front's own session to close. Each is caught now, and said in the daemon log.
  it('lets go of a session whose close fails with no rejection left for anybody to hold, and says so in the log', async () => {
    const sealed = opener([]);
    const failing = (id: string): Sealed => ({ id, open: () => ({ ...sealed(id).open(), close: () => Promise.reject(new Error('close failed')) }) });
    let held = failing('sup');
    const said: string[] = [];
    const asides = createAsides(() => [held], (line) => said.push(line));
    let closed = false;
    const left = await unhandledBy(async () => {
      asides.hold();
      asides.release();
      asides.hold();
      held = failing('other');
      asides.follow();
      closed = (await tryCatch(() => asides.close())).ok;
    });
    expect([closed, left]).toEqual([true, []]);
    expect(said).toEqual(['sup', 'sup', 'other'].map((id) => `the aside session kept for ${id} did not close: close failed`));
  });
});

describe('spend', () => {
  const REQ: ChatRequest = { model: 'm', prefix: 'p', messages: [{ role: 'user', content: 'q' }], tools: [], toolChoice: 'none', maxOutputTokens: 8, effort: 'none' };
  it('cancels a stalled model stream and drains the session close once before returning', async () => {
    const scope = createCancellation();
    const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>(), closed = Promise.withResolvers<undefined>();
    const close = vi.fn(async () => { closed.resolve(undefined); await release.promise; });
    const provider: Provider = {
      id: 'openai', toolMode: 'none', keepsHistory: false, close,
      stream: async function* () { entered.resolve(undefined); await release.promise; yield { type: 'error', message: 'late response ignored' }; },
    };
    const call = scope.run(() => spend(provider, REQ, new AbortController().signal));
    const refused = expect(call).rejects.toThrow('planned work stopped for shutdown');
    try {
      await entered.promise;
      scope.stop();
      await refused;
      await closed.promise;
      const draining = vi.fn();
      const idle = scope.drain().then(draining);
      await Promise.resolve();
      expect(draining).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(1);
      release.resolve(undefined);
      await idle;
      expect(close).toHaveBeenCalledTimes(1);
    } finally { release.resolve(undefined); scope.stop(); await scope.drain(); }
  });
  /** A session whose close fails. Cut off, its turn outlives the abort by a tick of the event loop — as a real one
   *  does while its stream winds down; answering, it throws, which is a call that ends too. */
  const failingClose = (turn: 'cut off' | 'throws'): Provider => ({
    id: 'openai',
    toolMode: 'none',
    keepsHistory: true,
    stream: async function* (_req, signal): AsyncGenerator<StreamEvent> {
      if (turn === 'throws') throw new Error('stream broke');
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => { resolve(); }, { once: true }));
      await sleep(20);
      yield { type: 'error', message: 'aborted' };
    },
    close: () => Promise.reject(new Error('close failed')),
  });

  // aside-tail row 2: the deadline's close was `void`ed, so a close that rejects rejected into nobody while the call
  // was still winding down — an unhandled rejection, which ends a Node process — and the same promise then threw out
  // of a function whose callers are promised a Result.
  it('reads a close that fails at the deadline once, in the call’s own result, and throws nothing', async () => {
    const said = async (turn: 'cut off' | 'throws'): Promise<string> => {
      const spent = await tryCatch(() => spend(failingClose(turn), REQ, AbortSignal.timeout(5)));
      return spent.ok ? (spent.value.ok ? 'answered' : spent.value.error) : `threw: ${spent.error.message}`;
    };
    const left = await unhandledBy(async () => {
      expect([await said('cut off'), await said('throws')]).toEqual(['aborted — and its session did not close: close failed', 'stream broke — and its session did not close: close failed']);
    });
    expect(left).toEqual([]);
  });
});

// 2026-10-14: a new key pasted with /key reopened the chat, but the supervisor's session kept ahead was opened on the old
// key and was the next take's — so its first call after the paste went out on the key you replaced.
describe('a new key', () => {
  it('closes every session kept ahead on a key, the front’s and a goal’s, so the next take opens on the new one', () => {
    const [key] = KEYS;
    if (key === undefined) throw new Error('a vendor takes a key');
    let now = 'old';
    const log: string[] = [];
    const names = new Map<Provider | null, string>();
    const on = (id: string): Sealed => ({
      id,
      open: (): Provider => {
        const name = `${id}@${now}`;
        log.push(`open ${name}`);
        const provider: Provider = { id: 'openai', toolMode: 'none', keepsHistory: true, stream: () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true as const, value: undefined }) }) }), close: () => Promise.resolve(void log.push(`close ${name}`)) };
        names.set(provider, name);
        return provider;
      },
    });
    const [sup, plan, goal] = [on(`${key.family}:model-a`), on(`${key.plan.family}:model-b`), on(goalId(`${key.family}:model-a`))];
    const front = createAsides(() => [sup, plan]);
    const pool = createAsides(() => [goal]);
    const asides = pooled(front, pool, isGoalId);
    asides.hold();
    pool.hold();
    now = 'new';
    asides.onNewKey();
    expect(log.filter((l) => l.startsWith('close'))).toEqual([`close ${sup.id}@old`, `close ${goal.id}@old`]);
    const nameOf = (p: Provider | null): string | undefined => names.get(p);
    expect([nameOf(asides.take(sup)), nameOf(asides.take(goal)), nameOf(asides.take(plan))]).toEqual([`${sup.id}@new`, `${goal.id}@new`, `${plan.id}@old`]);
  });
});
