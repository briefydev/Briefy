// Capacity belongs to a model on one login; the task keeps its session while it recovers. Whether a task may move to
// the next model of that login while its own is down is the owner's to say, once, for every repo (`config.modelFallback`).
import { sleep } from '../core/time.js';
import { tryCatch, type Result } from '../core/result.js';
import type { Config } from '../core/config.js';
import { discovered, factsOf, isSignIn, newestOf } from '../providers/catalog.js';
import { bareModel } from '../providers/models.js';
import { modelCapacity } from '../providers/retry.js';
import { familyOfAdapter, type AdapterId } from '../workers/adapter.js';
import { asEffort, levelFor } from './effort.js';
import { pausedOutcome, waiting, type Leg, type Progress, type TaskRunnerOptions } from './legs.js';
import type { Switcher, Wanted } from './task-switch.js';
import type { Leased } from '../workers/pool.js';
import type { Asker } from './ask.js';

type Going = { readonly taskId: string; readonly lease: { readonly adapter: AdapterId; readonly model: string | null }; readonly effort?: string | undefined };
/** The owner's answer as the moves read it: '' while never asked, and for a word this build does not know. */
type Fallback = '' | 'move' | 'wait';
type Consent = { readonly word: () => Fallback; readonly ask: (taskId: string, why: string) => void };
type Deps<P> = {
  readonly move: (p: P, model: string, effort: string | undefined) => Promise<Result<P, string>>;
  readonly say: (taskId: string, text: string) => void;
  readonly problem: (p: P, error: string) => void;
  readonly stopped: (taskId: string) => boolean;
  readonly held?: (p: P) => P;
  readonly allowsModel?: (taskId: string, model: string | null, adapter?: AdapterId) => boolean;
  /** Absent, nothing was said: no task moves off its model. */
  readonly consent?: Consent;
};

export const MOVE = 'Move to the next model';
export const WAIT = 'Keep waiting';
type Kept = { readonly asker: Asker; readonly config?: () => Partial<Pick<Config, 'modelFallback'>>; readonly save?: (patch: Pick<Config, 'modelFallback'>) => Promise<void> };

/** One card for every task that meets a model down, until it is answered. An answer outside its options — withdrawn,
 *  parked, unasked — keeps nothing, so the next outage asks again; an answer the config could not keep holds for this
 *  run and the row says so. */
const consentOf = (o: Kept, say: (taskId: string, text: string) => void): Consent => {
  let said: Fallback = '';
  let asking = false;
  const word = (): Fallback => {
    const kept = o.config?.().modelFallback ?? '';
    return kept === 'move' || kept === 'wait' ? kept : said;
  };
  const ask = (taskId: string, why: string): void => {
    if (asking || word() !== '') return;
    asking = true;
    void o.asker.ask(`${why}\n\nWhile a model is down, may a task move to the next model on the same login? Briefy keeps this answer for every repo and says each move on the task’s row.`, [MOVE, WAIT], { id: 'model-fallback', kind: 'question' }).then(async (answer) => {
      asking = false;
      if (answer !== MOVE && answer !== WAIT) return;
      said = answer === MOVE ? 'move' : 'wait';
      const saved = await tryCatch(async () => { await o.save?.({ modelFallback: said }); });
      if (!saved.ok) say(taskId, `model fallback “${answer}” was not saved (${saved.error.message}); it holds until Briefy restarts`);
    });
  };
  return { word, ask };
};

/** The task runner uses the same live move and row updates as an explicit switch, with rotation forbidden. */
export const taskCapacity = (o: Pick<TaskRunnerOptions, 'store' | 'bus'> & Kept & { readonly assign?: Pick<TaskRunnerOptions['assign'], 'allowsModel'> }, switcher: Switcher<Leased>, stopped: (taskId: string) => boolean): ReturnType<typeof createCapacity<Progress>> => {
  const say = (taskId: string, text: string): void => { waiting(o, taskId, text); };
  const consent = consentOf(o, say);
  o.bus.subscribe((e) => {
    if (e.type === 'task.alert' && e.kind === 'no-start' && modelCapacity(e.detail)) consent.ask(e.taskId, e.detail);
  });
  return createCapacity<Progress>({
    stopped, consent, say, held: (p) => {
      const current = switcher.held(p);
      if (current.lease.model !== null && current.lease.model !== p.lease.model) current.watch.retarget(current.lease.model);
      return current;
    },
    allowsModel: (taskId, model, adapter) => o.assign?.allowsModel?.(taskId, model, adapter) ?? true,
    move: async (p, model, effort) => {
      const moved = await switcher.retarget(p.taskId, { adapter: p.lease.adapter, model, ...(effort === undefined ? {} : { effort }) });
      if (moved.ok) p.watch.retarget(model);
      return moved.ok ? { ok: true, value: switcher.held(p) } : moved;
    },
    problem: (p, error) => {
      if (p.lease.worker.problem !== undefined) p.lease.worker.problem(error);
      // **A line on the task's row, never a card** (the owner, 2026-11-30): its one answer, `I’ll retry`, asked nothing.
      else say(p.taskId, `${error} — when capacity returns, /resume ${p.taskId} tries it again`);
    },
  });
};

const FIRST_WAIT_MS = 5_000;
const SECOND_WAIT_MS = 15_000;
const LAST_WAIT_MS = 60_000;
const WAITS = [FIRST_WAIT_MS, SECOND_WAIT_MS, LAST_WAIT_MS] as const;
const HOLD_MS = 120_000;
const CONTINUE = 'The model was temporarily at capacity. Continue the interrupted turn from your session history and checkout; keep completed work and do not repeat it.';

/** The next slot uses the catalog's existing ordering and only this sign-in's actual list. No dated defaults. */
const nextOf = (adapter: AdapterId, model: string | null): string | null => {
  const family = familyOfAdapter(adapter);
  if (model === null || family === null || !isSignIn(family)) return null;
  const found = discovered(family);
  const line = newestOf(found.map(() => model), found);
  const at = line.indexOf(bareModel(model));
  return at < 0 ? null : line[at + 1] ?? null;
};

const effortOn = (effort: string | undefined, model: string): string | undefined => {
  if (effort === undefined) return undefined;
  const wanted = asEffort(effort);
  return wanted === null ? '' : levelFor(wanted, factsOf(model)?.efforts ?? null) ?? '';
};

/** Failed turns may already have spent tokens or changed files. Keep their accounting and never replay their work. */
const combined = (before: Leg | null, now: Leg): Leg => before === null ? now : ({
  ...now, touched: before.touched || now.touched,
  contextTokens: now.contextTokens ?? before.contextTokens, window: now.window ?? before.window,
  spent: { raw: before.spent.raw + now.spent.raw, weighted: before.spent.weighted + now.spent.weighted, cacheRatio: now.spent.cacheRatio },
});

type Trying<P> = { p: P; readonly input: string; asked: string; retry: number; names: string[] };
type Ended<P> = { readonly p: P; readonly leg: Leg };
type Route = { readonly adapter: AdapterId; readonly model: string | null; readonly names: readonly string[] };
/** A model down until `until`: `why` is what the row says of the move off it. */
type Hold = { readonly until: number; readonly why: string };
type Down = { readonly next: string; readonly said: string };

export const createCapacity = <P extends Going>(d: Deps<P>): {
  readonly model: (adapter: AdapterId, model: string | null, taskId?: string) => string | null;
  readonly forget: (taskId: string) => void;
  readonly run: (p: P, input: string, turn: (p: P, input: string) => Promise<Leg>) => Promise<{ readonly p: P; readonly leg: Leg }>;
  /** A turn's vendor is retrying or waiting: the model is down for the next spawn, and the owner is asked once. */
  readonly down: (p: P, reason: string) => void;
  /** Where a fresh session goes after its own model went down: the next model, said on the row, or null to stay. */
  readonly instead: (p: P) => Wanted | null;
} => {
  const holds = new Map<string, Hold>();
  const routes = new Map<string, Route>();
  const key = (adapter: AdapterId, model: string | null): string => `${adapter}:${bareModel(model ?? '')}`;
  const hold = (adapter: AdapterId, model: string | null, why: string): void => { holds.set(key(adapter, model), { until: Date.now() + HOLD_MS, why }); };
  const allowed = (taskId: string | undefined, name: string, adapter: AdapterId): boolean => taskId === undefined || d.allowsModel?.(taskId, name, adapter) !== false;
  /** Only with the owner's `move`, and only to the next model this login lists. */
  const downTo = (adapter: AdapterId, name: string | null, taskId: string | undefined): Down | null => {
    const held = holds.get(key(adapter, name));
    if (d.consent?.word() !== 'move' || held === undefined || held.until <= Date.now()) return null;
    const next = nextOf(adapter, name);
    return next === null || !allowed(taskId, next, adapter) ? null : { next, said: `${name ?? 'selected model'} ${held.why}: on ${next}` };
  };
  const taken = (taskId: string, adapter: AdapterId, name: string | null, down: Down): string => {
    routes.set(taskId, { adapter, model: down.next, names: [name ?? 'selected model', down.next] });
    d.say(taskId, down.said);
    return down.next;
  };
  const model = (adapter: AdapterId, name: string | null, taskId?: string): string | null => {
    if (taskId !== undefined) routes.delete(taskId);
    const down = downTo(adapter, name, taskId);
    if (down === null) return name;
    return taskId === undefined ? down.next : taken(taskId, adapter, name, down);
  };
  const namesOf = (p: P): string[] => {
    const route = routes.get(p.taskId);
    return route?.adapter === p.lease.adapter && route.model === p.lease.model ? [...route.names] : [p.lease.model ?? 'selected model'];
  };
  const refresh = (s: Trying<P>): void => {
    const current = d.held?.(s.p) ?? s.p;
    if (current.lease.model !== s.p.lease.model || current.lease.adapter !== s.p.lease.adapter) { s.retry = 0; s.names = namesOf(current); }
    s.p = current;
  };
  /** Without the owner's `move` — their word to wait, or no word yet — the task waits for a `/resume` rather than failing. */
  const exhausted = (p: P, r: Leg, names: readonly string[], why = ''): { readonly p: P; readonly leg: Leg } => {
    const pause = p.lease.adapter === 'codex-native' || d.consent?.word() !== 'move';
    const error = `${names.join(' and ')} at capacity: ${r.error ?? ''}${why}`;
    if (!pause) d.problem(p, error);
    // A selected route that answered capacity must never fall through to another adapter as a no-start.
    return { p, leg: { ...r, output: null, error: pause ? pausedOutcome(error) : error, touched: true } };
  };
  const fallback = async (s: Trying<P>, total: Leg): Promise<Ended<P> | null> => {
    if (d.consent?.word() !== 'move') return exhausted(s.p, total, s.names, '; resume when capacity returns');
    const next = s.names.length === 1 ? nextOf(s.p.lease.adapter, s.p.lease.model) : null;
    if (next === null) return exhausted(s.p, total, s.names, s.names.length === 1 ? '; no next model is listed for this login and model line' : '');
    if (d.allowsModel?.(s.p.taskId, next, s.p.lease.adapter) === false) return exhausted(s.p, total, s.names, '; the next model is excluded for this task');
    const moved = await d.move(s.p, next, effortOn(s.p.effort, next));
    if (!moved.ok) return exhausted(s.p, total, s.names, `; live fallback ${next} refused: ${moved.error}`);
    d.say(s.p.taskId, `${s.p.lease.model ?? 'selected model'} at capacity: on ${next}`);
    s.names.push(next); s.p = moved.value; s.retry = 0;
    routes.set(s.p.taskId, { adapter: s.p.lease.adapter, model: next, names: [...s.names] });
    return null;
  };
  const again = async (s: Trying<P>, total: Leg): Promise<Ended<P> | null> => {
    hold(s.p.lease.adapter, s.p.lease.model, 'at capacity');
    d.consent?.ask(s.p.taskId, `${s.p.lease.model ?? 'selected model'}: ${total.error ?? 'at capacity'}`);
    if (d.stopped(s.p.taskId)) return { p: s.p, leg: total };
    const wait = WAITS[s.retry];
    if (wait === undefined) return fallback(s, total);
    s.retry += 1;
    d.say(s.p.taskId, `${s.p.lease.model ?? 'selected model'} at capacity: retry ${String(s.retry)}/${String(WAITS.length)}`);
    await sleep(wait);
    return d.stopped(s.p.taskId) ? { p: s.p, leg: total } : null;
  };
  const down = (p: P, reason: string): void => {
    hold(p.lease.adapter, p.lease.model, 'unreachable');
    d.consent?.ask(p.taskId, `${p.lease.model ?? 'selected model'}: ${reason}`);
  };
  const instead = (p: P): Wanted | null => {
    const to = downTo(p.lease.adapter, p.lease.model, p.taskId);
    return to === null ? null : { adapter: p.lease.adapter, model: taken(p.taskId, p.lease.adapter, p.lease.model, to) };
  };
  return { model, down, instead, forget: (taskId) => { routes.delete(taskId); }, run: async (start, input, turn) => {
    const s: Trying<P> = { p: start, input, asked: input, retry: 0, names: namesOf(start) };
    let total: Leg | null = null;
    let refused = false;
    for (;;) {
      refresh(s);
      const r = await turn(s.p, s.asked);
      total = combined(total, r);
      if (r.error === null || !modelCapacity(r.error)) {
        if (r.error === null) holds.delete(key(s.p.lease.adapter, s.p.lease.model));
        return { p: s.p, leg: { ...total, touched: total.touched || refused } };
      }
      refused = true;
      const ended = await again(s, total);
      if (ended !== null) return ended;
      s.asked = total.touched ? CONTINUE : s.input;
    }
  } };
};
