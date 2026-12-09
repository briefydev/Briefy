// The aside's sessions (16.5, M17 E6): every call outside the conversation gets a session that has heard nothing.
//
// One session per candidate, reused by every caller, was a conversation between strangers. A plan login's session
// keeps its own history, so a worker's question the answerer put to it was still in context when the planner wrote
// the next goal's plan and when the judge read the next command — measured on a real session on 2026-09-13: a
// codeword put in one call was repeated back by the next, and a fresh session answered "NONE" (aside-history).
// A session opened at the moment of the call pays the vendor CLI's boot inside the caller's deadline (up to 4.8 s
// on the same day, against the answerer's 5 s), and one opened ahead of it does not (within ~0.1 s of a reused
// one, over four runs on two models), so **one is kept open ahead — for the supervisor, and for nobody else**.
//
// Nobody else, because an idle session is a vendor CLI's process, and the one role whose calls are asides with a
// deadline is the supervisor's (the answerer and the judge, 5 s each). A slot that followed whichever candidate
// called last made two callers on two candidates close each other's ready session, so every call opened cold and
// opened a second session nobody took (R20 pass 8). A ladder rung that is not the supervisor opens at its call:
// the spec compiler that climbs it has a whole turn's budget, and a session kept for every rung it reached would
// be an idle process for a model the owner gave no role.
//
// **And for the quick door, once a goal has used it** (browser speed, 2026-10-05): a goal's validator and choose rung
// run on the quickest model signed in (`front.ts quick`), each with a deadline inside the goal's own clock, and a
// session opened at the call paid the CLI's boot there — the deadline calls the supervisor's session was kept for.
import { log } from '../core/log.js';
import { attempt, err, tryCatch, type Result } from '../core/result.js';
import { KEYS } from '../providers/keys.js';
import { collectText } from '../providers/stream.js';
import type { ChatRequest, Provider } from '../providers/types.js';
import { cancellationIO, withAbort } from '../core/abort.js';

/** A candidate as the aside sees one: its id, and the session it opens without tools. */
export type Sealed = { readonly id: string; readonly open: () => Provider };

export type Asides = {
  /** A session for **one** call on `who`, never handed out before and never handed out again: the caller closes it
   *  when the call is over (`spend`). On the held candidate it is the one kept ahead, and the next is opened here;
   *  on any other, nothing is kept. Null once closed: a front shutting down opens no process nobody would close. */
  readonly take: (who: Sealed) => Provider | null;
  /** Keep a session open ahead for the held candidate, and close the one kept for a candidate no longer held: a
   *  worker has started, so the supervisor's deadline calls are near. */
  readonly hold: () => void;
  /** The same, only where a session is already kept — a switch or a moved role. The kept session follows the role,
   *  and a model that left it has its session closed; a repo that never needed one is not given one here. */
  readonly follow: () => void;
  /** Close the session kept ahead and keep none — **its repo has left briefy** (`/repo archive|remove`, aside-tail
   *  row 1), and a kept session is a vendor CLI's process for a repo nobody works in. Not `close`: a client may still
   *  stand in the repo, and a worker started there again is what keeps one ahead again. */
  readonly release: () => void;
  /** Close every session kept ahead on a key — **a key changed** (2026-10-14: a session kept on the old key was the next
   *  take's, so the supervisor's first call after `/key` went out on the key you replaced). The next take opens on the
   *  key as it is now; a session on a plan stays. */
  readonly onNewKey: () => void;
  /** Close the session kept ahead, and keep none after — a front shutting down. */
  readonly close: () => Promise<void>;
};

/** A session's close as a Result: it never rejects, whoever started it. */
const closeOf = (provider: Provider): Promise<Result<void, Error>> => tryCatch(() => provider.close());

/** A candidate's id names its family first (`<family>:<model>`), and a goal's door only adds to its end (`goal-doors.ts`). */
const onAKey = (id: string): boolean => KEYS.some((k) => id.split(':')[0] === k.family);

/** `held` is read at every call, never kept: the supervisor is a role, and a role moves — and so is the quick door's
 *  model once a goal has called it (browser speed, 2026-10-05: the validator and the choose rung each opened a vendor
 *  CLI cold inside a goal). One session is kept ahead for each held candidate. **A kept session that does not
 *  close is said in `said`** — the daemon log, since nobody waits on it (§25.99 row 6): `release` and `hold` `void`ed
 *  the close, so a rejecting one was an unhandled rejection, which ends the daemon, and `close` let it out of a
 *  shutdown that still had the front's own session and the pool to close. */
export const createAsides = (held: () => readonly Sealed[], said: (line: string) => void = log): Asides => {
  const ahead = new Map<string, Provider>();
  // A take after `close` kept a session ahead that nothing was left to close (R20 pass 8, aside filed).
  let closed = false;
  const letGo = async (id: string, provider: Provider): Promise<void> => {
    const gone = await closeOf(provider);
    if (gone.ok) return;
    attempt(() => {
      said(`the aside session kept for ${id} did not close: ${gone.error.message}`);
    });
  };
  const release = (): void => {
    for (const [id, provider] of ahead) void letGo(id, provider);
    ahead.clear();
  };
  const hold = (): void => {
    const wanted = closed ? [] : held();
    for (const [id, provider] of ahead) {
      if (wanted.some((w) => w.id === id)) continue;
      ahead.delete(id);
      void letGo(id, provider);
    }
    for (const w of wanted) if (!ahead.has(w.id)) ahead.set(w.id, w.open());
  };
  const follow = (): void => {
    if (ahead.size > 0) hold();
  };
  return {
    take: (who) => {
      if (closed) return null;
      // A rung's call keeps nothing for a supervisor nobody called (bun-aside merge review); it still closes a
      // session kept for a model that has left the role.
      if (held().some((h) => h.id === who.id)) hold();
      else follow();
      const ready = ahead.get(who.id);
      if (ready === undefined) return who.open();
      ahead.set(who.id, who.open());
      return ready;
    },
    hold,
    follow,
    release,
    onNewKey: () => {
      for (const [id, provider] of ahead) {
        if (!onAKey(id)) continue;
        ahead.delete(id);
        void letGo(id, provider);
      }
    },
    close: async () => {
      closed = true;
      const closing = [...ahead];
      ahead.clear();
      await Promise.all(closing.map(([id, provider]) => letGo(id, provider)));
    },
  };
};

/** One call on a session taken for it, closed when the call is over — **or at its deadline, if that comes first**
 *  (R20 pass 8, aside filed). The session ends with the call either way, so a turn cut off at the deadline is not
 *  drained for a next turn it never takes, and the caller — a worker held on the answerer's five seconds — is not
 *  kept waiting for one.
 *
 *  **A close that fails is read here, once, whichever end started it** (aside-tail row 2). The deadline's close
 *  used to be `void`ed while the call was still winding down, so a close that rejected rejected into nobody — an
 *  unhandled rejection, which ends a Node process — and then threw out of a function whose callers are promised a
 *  Result. It is the call's failure now: a session left open is not a call that ended as it should. */
export const spend = (provider: Provider, req: ChatRequest, deadline: AbortSignal): ReturnType<typeof collectText> => cancellationIO(async (stop) => {
  const signal = stop === undefined ? deadline : AbortSignal.any([stop, deadline]);
  let closing: Promise<Result<void, Error>> | null = null;
  const close = (): Promise<Result<void, Error>> => (closing ??= closeOf(provider));
  const atDeadline = (): void => {
    void close();
  };
  signal.addEventListener('abort', atDeadline, { once: true });
  const collected = await tryCatch(() => withAbort(collectText(provider, req, signal), stop));
  signal.removeEventListener('abort', atDeadline);
  const closed = await close();
  const outcome = collected.ok ? collected.value : err(collected.error.message);
  if (closed.ok) return outcome;
  return err(`${outcome.ok ? 'answered' : outcome.error} — and its session did not close: ${closed.error.message}`);
});

/** **Two pools as one** (browser speed, 2026-10-05): the front's — its supervisor's session, held when a worker starts —
 *  and a goal's (`goal-doors.ts`), held while pages are driven. A take goes to the pool its id is in; a switch, a repo
 *  that left, a new key and a shutdown reach both; a started worker holds the front's alone. */
export const pooled = (front: Asides, goal: Asides, isGoal: (id: string) => boolean): Asides => ({
  take: (who) => (isGoal(who.id) ? goal : front).take(who),
  hold: front.hold,
  follow: () => {
    front.follow();
    goal.follow();
  },
  release: () => {
    front.release();
    goal.release();
  },
  onNewKey: () => {
    front.onNewKey();
    goal.onNewKey();
  },
  close: async () => {
    await Promise.all([front.close(), goal.close()]);
  },
});
