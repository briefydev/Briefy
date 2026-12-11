// The front's actions (front-door E1, docs/research/front-door-2026-10-27.md): a slash command, a `+` filing, a rule to
// keep, an answer from Briefy's own state — every line no model answers — taken at once, never behind the chat's turn.
// On 2026-10-27 the front's one lane held 41 `/merge` turns for 86 min in a day (up to 10.2 min each), and one chat turn
// that dug for 26 min held 13 lines behind it. An action waits only for earlier actions on what it holds: its task, so
// `/resume 5` then `/merge 5` keep their order, and the owner's checkout, so no two acts run git in it at once. The
// conversation keeps its own lane (`front-lane.ts`): what a turn says is still said in the order it was typed.
import { randomUUID } from 'node:crypto';
import type { EventBus, TurnKind } from '../core/events.js';
import { isGoalId } from '../core/goal.js';
import { PHONE_FROM, type Door } from '../core/relay.js';
import { route, saysNoWork } from '../core/router.js';
import { sameKey } from '../core/same-path.js';
import { TAKEN } from '../core/words.js';
import { err, ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { LaterOutcome } from '../memory/store-later.js';
import { log } from '../core/log.js';
import { endedOr, GONE, ownInto, type Caller, type Filed, type Filing, type Own } from './front-lane.js';
import { workNamed } from './review-name.js';

/** The kinds a forced `kind: 'task'` is allowed to override. The `+` dialog asks for a piece of work, so a line
 *  the router left to the model — which is every question and every piece of work — or nothing it could read is
 *  filed as the task it was typed as.
 *
 *  A command, a control line and a memory line are not guesses: the router reads those from the shape of the
 *  line, and its reading wins. `/model`, typed into `+`, was filed as task #60 and the worker read "/model" as
 *  the work — it added `"model"` to `checks` in `.briefy.json` and committed it (R27, the owner, 2026-09-08).
 *  The forced kind was the bypass; it keeps its purpose and loses the bypass. */
const FORCEABLE: ReadonlySet<TurnKind> = new Set<TurnKind>(['chat', 'unknown']);

/** No word pattern keeps a line as a rule here: the chat's model reads it and keeps what should be kept with `remember`.
 *  The re-read that did (P13) kept a question as a standing rule, "never change anything …" (developer drive, 2026-12-10). */
export const forcedKind = (input: string, forced: 'task' | undefined): TurnKind => {
  const read = route(input).kind;
  // …and a line with no work in it is never the box's to file: "Hey" goes to the conversation, which answers it or
  // says plainly why it cannot (`core/router.ts saysNoWork`).
  return forced !== undefined && FORCEABLE.has(read) && !saysNoWork(input) ? forced : read;
};

/** The commands that change the conversation itself — its model, its role — and so keep its lane, in their order with
 *  the turns around them; every other command is an action. */
const CONVERSATION: ReadonlySet<string> = new Set(['/model', '/use', '/role']);

/** Whether a line is an action: anything no model answers — a command, a filing, a rule, a line nobody can parse, a
 *  question Briefy answers from its own state (`here`, its answer) — but a `!` shell line and a conversation command. */
export const isAction = (kind: TurnKind, input: string, here: string | null): boolean =>
  !input.startsWith('!') && (kind !== 'chat' || here !== null) && !CONVERSATION.has(input.trim().split(/\s+/u)[0] ?? '');

/** **Who sent a line, when it is not the person at their own composer** (front-door E2): on 2026-10-27 another agent's
 *  `briefy say` lines were drawn in the chat as the owner's own. The label rides the line's `turn.started`, so a screen
 *  that replays the conversation draws it the same way; the composer's own lines carry none and stay `you`. */
const SAY_FROM = 'briefy say';
const AGENT_FROM = 'an agent';
export const lineFrom = (p: { readonly door?: Door | undefined; readonly via?: 'say' | 'mcp' | undefined }): { readonly from?: string } => {
  const from = p.door === 'remote' ? PHONE_FROM : p.via === 'say' ? SAY_FROM : p.via === 'mcp' ? AGENT_FROM : undefined;
  return from === undefined ? {} : { from };
};

/** Whether a line's sender is a script or an agent rather than a person — at their composer or on their phone. */
export const byMachine = (from: string | undefined): boolean => from === SAY_FROM || from === AGENT_FROM;

/** What a line nobody can parse gets instead of a confident paragraph. One line, and it names the one key that leads
 *  somewhere rather than listing commands to try (§27 P8). */
export const NOT_UNDERSTOOD = 'Not read as a question, a task or a rule — say it in a sentence, or `/` lists the commands.';

const CHECKOUT = 'checkout';
/** Commands known never to write the owner's checkout: each holds its task alone, or nothing. Every other command holds
 *  the checkout too — a command missing here waits behind a merge, it never races one. */
const CHECKOUT_FREE: ReadonlySet<string> = new Set(['/tell', '/switch', '/resume', '/review', '/report', '/diff', '/why', '/trace', '/turns', '/pause', '/kill', '/pin', '/first', '/recheck', '/dismiss', '/remove', '/forget', '/override', '/memory', '/status', '/update', '/models', '/decisions', '/failures', '/study', '/budget', '/effort', '/mode', '/settings', '/chatgpt', '/context', '/marks', '/theme', '/every']);
/** A task or goal named the way the commands take one: `5`, `#5`, `g12`. */
const TASK_WORD = /^#?(g?\d+)$/u;

/** What an action holds while it runs: `task:<id>` where its first word names one, and the checkout unless it is known
 *  never to write there. A filing holds nothing here: its rows keep the order the lines came in where they are written
 *  (`delegated.ts`), its reads run beside every other filing's (E171), and it never waits on the checkout — the one
 *  write it can make there, `.briefy.json`, takes the checkout's own turn as a merge does (`checks.ts refreshChecks`). A
 *  rule, a line nobody can parse and an answer from state hold nothing either. */
export const holds = (kind: TurnKind, input: string): readonly string[] => {
  if (kind !== 'command') return [];
  const [word = '', first = ''] = input.trim().split(/\s+/u);
  const named = TASK_WORD.exec(first)?.[1];
  const task = named === undefined ? [] : [`task:${named}`];
  return CHECKOUT_FREE.has(word) ? task : [CHECKOUT, ...task];
};

/** **A merge never holds the line that asked for it** (front-door E1): on 2026-10-27 41 `/merge` turns took 86 min, up
 *  to 10.2 min each, and the line that asked — a `briefy say`, the composer's — was held the whole while for an answer
 *  the news says anyway. It still runs as an action, after the earlier actions on its task and the checkout and before
 *  the later ones, and is never dropped when its caller leaves — nor when its daemon goes (`createLater`). One that ends
 *  within `TAKEN_MS` answers in its own words; one still running is answered as taken, and how it ended is said as news
 *  (`soonOrNews`). */
const LATER: ReadonlySet<string> = new Set(['/merge']);
/** A merge that ends within this answers with its own words — a refusal stays a refusal, a landing keeps its `^Z`. Under
 *  a second (E171, 2026-10-28): at 1.5 s a burst's /merge answered at 1.74 s, past the one-second p95 the front door is
 *  held to; a merge still going is said as news, so a shorter wait loses no word. */
const TAKEN_MS = 600;
const NEWS_RETRY_MS = 1_000;

/** Whether a command is taken now and said later: a merge that names its task or goal. A bare `/merge` is its usage line. */
export const later = (kind: TurnKind, input: string): boolean => {
  const [word = '', first = ''] = input.trim().split(/\s+/u);
  return kind === 'command' && LATER.has(word) && TASK_WORD.test(first);
};

/** The task or goal a command names, as the commands take one: `5` of `/merge #5`. */
const namedIn = (input: string): string => TASK_WORD.exec(input.trim().split(/\s+/u)[1] ?? '')?.[1] ?? '';

/** What a kept command names, and the store's row of it: none where no task or goal has that id. */
const rowNamed = (store: Pick<Store, 'task' | 'goal'>, input: string): { readonly id: string; readonly row: ReturnType<Store['task'] | Store['goal']> } => { const id = namedIn(input); return { id, row: isGoalId(id) ? store.goal(id) : store.task(id) }; };
/** Whether what a kept command names has merged: one cut after it landed is not run again. */
const merged = (store: Pick<Store, 'task' | 'goal'>, input: string): boolean => { const { row } = rowNamed(store, input); return row.ok && row.value?.state === 'merged'; };

/** How a command taken for later ended, as one line of news — or nothing, for a task or a goal it merged: that
 *  `task.merged` or `goal.merged` is news already (`front-wake.ts mergedLine`), and the same landing would be said twice
 *  (the sixth walk, 2026-11-29: "goal g1 merged", then "merged goal g1 … 6 files landed"). A refusal is the refusal's own
 *  words, which name the work: led by the command typed, its `/merge 19` was the chip under "…, /merge 21 lands both". */
export const endedNews = (input: string, r: Result<string, string>, store: Pick<Store, 'task' | 'goal'>): string | null => {
  if (r.ok) return merged(store, input) ? null : r.value;
  const id = namedIn(input);
  const work = isGoalId(id) ? `goal ${id}` : `task #${id}`;
  return new RegExp(`${work}\\b`, 'u').test(r.error) ? r.error : `${work} did not land — ${r.error}`;
};

/** Where a command taken for later says how it ended, once it is news — and, where it has words of its own for being
 *  taken, those (`preparing.ts`: a filing names the task it filed). */
type Ending = {
  readonly news: (r: Result<string, string>) => string | null;
  readonly say: (news: string, id?: string) => Promise<void> | void;
  readonly taken?: string;
  readonly deferred?: () => void;
};

/** How a command taken for later ended, said as news once it does. */
const newsOf = (said: Promise<Result<string, string>>, end: Ending): void => {
  void said.then(async (r) => {
    const news = end.news(r);
    if (news !== null) await end.say(news);
  });
};

/** The command's own answer where it ends within `TAKEN_MS`, else the line that says it is taken — and how it ended
 *  said as news when it does. */
export const soonOrNews = async (said: Promise<Result<string, string>>, input: string, end: Ending): Promise<Result<string, string>> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = await Promise.race([said, new Promise<null>((resolve) => { timer = setTimeout(() => { resolve(null); }, TAKEN_MS); })]);
  clearTimeout(timer);
  if (soon !== null) return soon;
  end.deferred?.();
  newsOf(said, end);
  return ok(end.taken ?? `${input.trim()} ${TAKEN}`);
};

export type Actions = {
  /** The action's turn, once every earlier action on what it holds has ended — and, as on the lane, dropped there when
   *  its caller left first. It names what its own acts filed and resumed (`ownInto`), whichever actions run beside it. */
  readonly line: <T>(keys: readonly string[], caller: Caller | undefined, turn: (own: Own) => Promise<Result<T, string>>) => Promise<Result<T & Filing, string>>;
  /** Every action taken so far ended, or one model round gone by — whichever comes first, as `Lane.drained`. */
  readonly drained: () => Promise<void>;
};

export const createActions = (bus: EventBus, filing: Filed = (filed) => ({ filed })): Actions => {
  /** The newest action on each thing held: the next one on it starts after that one ends. */
  const tails = new Map<string, Promise<unknown>>();
  const running = new Set<Promise<unknown>>();
  const line = <T>(keys: readonly string[], caller: Caller | undefined, turn: (own: Own) => Promise<Result<T, string>>): Promise<Result<T & Filing, string>> => {
    const before = keys.map((k) => tails.get(k) ?? Promise.resolve());
    const job = Promise.all(before).then(async (): Promise<Result<T & Filing, string>> => {
      if (caller?.aborted === true) return err(GONE);
      const filed: string[] = [];
      const r = await turn(ownInto(bus, filed, caller?.filed));
      return r.ok ? ok({ ...r.value, ...filing(filed) }) : r;
    });
    const ended = job.catch(() => undefined);
    for (const k of keys) tails.set(k, ended);
    running.add(ended);
    void ended.then(() => {
      running.delete(ended);
      for (const k of keys) if (tails.get(k) === ended) tails.delete(k);
    });
    return job;
  };
  return { line, drained: () => endedOr(Promise.all([...running])) };
};

/** **A command taken for later outlives the daemon that took it** (2026-10-28, briefy-5a's report): it lived in this
 *  daemon's memory alone, so the restart for main at 13:25 dropped the `/merge g188` taken at 13:19 with no word, and
 *  restarts came every 15 min that day. It is kept in the store from acceptance through outcome publication
 *  (`store-later.ts`): whatever cuts it — an update's deadline, a crash, a kill — the next daemon takes it up again at its
 *  boot and says how it ended. While it runs here it holds the update's safe point and the idle clocks (`laterRunning`). */
const taking = new Map<string, { readonly repo: string; readonly input: string }>();

/** The commands taken for later and still running in this daemon: one repo's, or every repo's. */
export const laterRunning = (repo?: string): readonly string[] => [...taking.values()].flatMap((t) => (repo === undefined || sameKey(t.repo, repo) ? [t.input] : []));

/** What a front's commands taken for later need: where they are kept, how one runs, and how its end is said. */
export type Later = {
  readonly store: Pick<Store, 'keepLater' | 'finishLater' | 'endLater' | 'laterIn' | 'task' | 'goal' | 'recent' | 'tasks' | 'goals'>;
  readonly repo: string;
  readonly run: (input: string, door: Door, own: Own) => Promise<Result<string, string>>;
  readonly ending: (input: string) => Ending;
};

export type Taken = {
  /** A command taken now and said later (`later`): kept until it ends, and run in its place among the actions on what it
   *  holds, with no caller to leave — `answer` is handed what the line answers now. */
  readonly take: <T>(input: string, door: Door, answer: (now: () => Promise<Result<string, string>>) => Promise<Result<T, string>>) => Promise<Result<T & Filing, string>>;
  /** What a daemon before this one took and never saw end, taken up again — each once — and how it ended said as news. */
  readonly again: () => void;
};

export const createLater = (actions: Pick<Actions, 'line'>, l: Later): Taken => {
  /** What its end says: null while it has not run, `''` where nothing is to be said. */
  type Delivery = { news: string | null };
  const checked = <T>(r: Result<T, Error>): T => {
    if (r.ok) return r.value;
    throw new Error(`deferred merge storage failed: ${r.error.message}`, { cause: r.error });
  };
  const save = (id: string, news: string | null): void => {
    try { checked(l.store.finishLater(id, { news })); }
    catch (cause: unknown) { log(`outcome not saved; retained until news is recorded: ${String(cause)}`); }
  };
  const heard = (id: string): boolean => checked(l.store.recent(['turn.delta'], 1, l.repo, { turns: [id] })).length > 0;
  /** `''`: nothing to say — the work's own event spoke (`endedNews`), and a stand-in line, "/merge 3 landed", was drawn as
   *  a bare chip under it (the sixth walk, 2026-11-29). */
  const publish = async (id: string, input: string, state: Delivery): Promise<void> => {
    const news = state.news ?? '';
    if (news !== '' && !heard(id)) {
      await l.ending(input).say(news, id);
      if (!heard(id)) throw new Error(`${input}: outcome news was not recorded; retained for restart`);
    }
    checked(l.store.endLater(id));
  };
  const deliver = (id: string, input: string, state: Delivery, work: () => Promise<void>): void => {
    taking.set(id, { repo: l.repo, input });
    void work().catch(async (cause: unknown) => {
      log(`${input} outcome retained for recovery: ${String(cause)}`);
      // An unreadable receipt is unknown, so let it fail into the retry rather than risk publishing twice.
      if (heard(id)) { checked(l.store.endLater(id)); return; }
      state.news ??= `${input.trim()} recovery held — ${String(cause)}`;
      save(id, state.news);
      await publish(id, input, state);
    }).catch((cause: unknown) => {
      log(`${input} recovery news could not be delivered: ${String(cause)}`);
      const timer = setTimeout(() => {
        if (!taking.has(id)) deliver(id, input, state, state.news === null ? work : () => publish(id, input, state));
      }, NEWS_RETRY_MS);
      timer.unref();
    }).finally(() => { taking.delete(id); });
  };
  const run = (id: string, input: string, door: Door, state: Delivery): Promise<Result<string, string>> => {
    taking.set(id, { repo: l.repo, input });
    return actions.line(holds('command', input), undefined, async (own) => ok({ said: await l.run(input, door, own) }))
      .then((r) => (r.ok ? r.value.said : r), (e: unknown) => err(e instanceof Error ? e.message : String(e)))
      .then((r) => {
        state.news = l.ending(input).news(r) ?? '';
        save(id, state.news === '' ? null : state.news);
        return r;
      });
  };
  const resume = (k: { readonly id: string; readonly input: string; readonly outcome: LaterOutcome | null }): void => {
    // A kept outcome's null news is the work's own event speaking (`store-later.ts`): nothing to say, never "not run".
    const state: Delivery = { news: k.outcome === null ? null : (k.outcome.news ?? '') };
    deliver(k.id, k.input, state, async () => {
      if (heard(k.id)) { checked(l.store.endLater(k.id)); return; }
      if (k.outcome !== null) { await publish(k.id, k.input, state); return; }
      if (merged(l.store, k.input)) {
        const id = namedIn(k.input);
        state.news = `${workNamed(id, '', l.store)} landed before the daemon restarted`;
      } else {
        await run(k.id, k.input, 'here', state);
      }
      await publish(k.id, k.input, state);
    });
  };
  return {
    take: async (input, door, answer) => {
      // A merge of nothing is said at once (outside test, 2026-12-11): queued behind another, `/merge 999` read "taken", exit 0.
      const { id: named, row } = rowNamed(l.store, input); if (row.ok && row.value === null) return err(isGoalId(named) ? `no goal ${named}` : `no task #${named}`);
      const id = randomUUID();
      const kept = l.store.keepLater(id, l.repo, input);
      if (!kept.ok) return err(`${input.trim()} was not taken: could not save it for restart — ${kept.error.message}`);
      const state: Delivery & { deferred: boolean } = { deferred: false, news: null };
      const said = run(id, input, door, state);
      try {
        const end = l.ending(input);
        const r = await answer(() => soonOrNews(said, input, {
          ...end,
          deferred: () => { state.deferred = true; },
          news: () => { deliver(id, input, state, () => publish(id, input, state)); return null; },
        }));
        if (!state.deferred) { checked(l.store.endLater(id)); taking.delete(id); }
        return r.ok ? ok({ ...r.value, filed: [] }) : r;
      } catch (cause: unknown) {
        taking.delete(id);
        return err(`${input.trim()} held — ${String(cause)}`);
      }
    },
    again: () => {
      const left = l.store.laterIn(l.repo);
      if (!left.ok) {
        void Promise.resolve(l.ending('/merge').say(`/merge recovery held — ${left.error.message}`)).catch((cause: unknown) => { log(String(cause)); });
        return;
      }
      for (const k of left.value) {
        if (taking.has(k.id)) continue;
        resume(k);
      }
    },
  };
};
