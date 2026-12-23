// Sub-agents in the fleet's ceiling (P15). The ceiling is how many things this machine runs at once — memory and
// cores, the smaller (`core/limits.ts machineHolds`) — and a worker with three sub-agents going is four of them:
// four streams of model calls, four sets of shells and builds on the same cores. Nothing counted the three.
//
// **Measured, and it changes the word, not the rule** (2026-09-13): on the headless client a sub-agent is not a
// process. Two ran inside the one client, which went from 217 to 297 MB with both, plus a few MB of shell each.
// So a unit here is a share of the machine's attention and cores, not another ~220 MB — the ceiling still holds,
// and the memory half of it was never what a sub-agent spends.
//
// A unit is taken where the call is made, before the sub-agent starts, where one is free. At the ceiling it starts all
// the same and is not counted (2026-12-15): refusing it made a worker do alone what its own CLI would have split. It is
// given back when the call's own result arrives, or when the worker goes.
//
// **Two sub-agents whose result is not their end** (R20 pass 8, filed), each held until the worker went — over the
// ceiling, and blocking every later park, since a park waits for sub-agents. Measured on the headless client
// (2026-09-13): one sent to the background returns its result at launch and runs on past the turn, and the stream
// says its end later, by the call's tool-use id; that end is what gives it back (`ended`). One started in a terminal
// someone opened on the session runs inside that terminal's process, whose results nothing relays: it is given back
// when that process goes — closed, or exited by itself (`endingWith`, `terminal-attach.ts`).
import { randomUUID } from 'node:crypto';
import type { EventBus } from '../core/events.js';
import { placesNow, type Semaphore } from '../core/semaphore.js';
import { plural } from '../core/words.js';
import type { Forbid, SpawnOptions, WorkerRef } from './adapter.js';
import { inBackground } from './describe.js';

/** The tools that start a sub-agent, by each route's name: the plan worker's `Task` and `Agent`, and Codex's
 *  `spawn_agent`, which its PreToolUse hook names with its namespace (`collaborationspawn_agent`, measured on CLI 0.166.0,
 *  2026-11-16). */
const SUBAGENT_TOOLS: ReadonlySet<string> = new Set(['Task', 'Agent', 'collaborationspawn_agent', 'spawn_agent']);
/** Whether a call starts a sub-agent, on any route. */
export const startsSubagent = (tool: string): boolean => SUBAGENT_TOOLS.has(tool);

export type Subagents = {
  /** What a worker is spawned with: its fan-out budget and its units of the fleet over the rules it already has. */
  readonly forbidFor: (workerId: string, forbid: Forbid) => Forbid;
  /** The worker is gone — closed, parked, rotated away: every unit it still held goes back. */
  readonly gone: (workerId: string) => void;
  /** Whether this worker has a sub-agent running right now. */
  readonly running: (workerId: string) => boolean;
  /** The work the call `id` started has ended, where its own result could not say so (`SpawnOptions.ended`). */
  readonly ended: (workerId: string, id: string) => void;
};

/** Every call a process makes, ended when that process is (`end`): a terminal's sub-agents run inside it and stop
 *  with it. A call the path hands no id is given one, so its end has something to name. */
export const endingWith = (o: Pick<SpawnOptions, 'forbid' | 'ended'>): { readonly forbid: Forbid; readonly end: () => void } => {
  const made = new Set<string>();
  return {
    forbid: (tool, input, id) => {
      const call = id ?? randomUUID();
      made.add(call);
      return o.forbid(tool, input, call);
    },
    end: () => {
      for (const call of made) o.ended?.(call);
      made.clear();
    },
  };
};

type Options = {
  readonly repo: string;
  readonly bus: EventBus;
  readonly fleet: Pick<Semaphore, 'borrow' | 'state' | 'reviews'>;
  /** Sub-agents one worker may start, read at the call (P14). */
  readonly fanOut: () => number;
  readonly ref: (workerId: string) => WorkerRef;
};

export const createSubagents = (o: Options): Subagents => {
  /** The sub-agents each worker has running, by the tool-use id of the call that started each one. */
  const running = new Map<string, Set<string>>();
  /** The ones a unit of the fleet was lent to, each with what gives that unit back: a start past the ceiling runs
   *  without one, and gives none back. */
  const lent = new Map<string, () => void>();
  const giveUnit = (id: string): void => {
    lent.get(id)?.();
    lent.delete(id);
  };
  /** Background sub-agents whose launch result is still to come: that result is not their end. */
  const launching = new Set<string>();
  /** Whether the call `id` is a sub-agent this worker runs already; how it starts is read off its input as it now is. */
  const countedAlready = (workerId: string, id: string, input: unknown): boolean => {
    if (running.get(workerId)?.has(id) !== true) return false;
    if (inBackground(input)) launching.add(id);
    else launching.delete(id);
    return true;
  };
  const say = (workerId: string): void => {
    o.bus.emit({ type: 'worker.subagents', taskId: o.ref(workerId).taskId ?? '', workerId, running: running.get(workerId)?.size ?? 0 });
    o.bus.emit({ type: 'wip.changed', ...placesNow(o.fleet) });
  };
  const giveBack = (workerId: string, id: string): void => {
    if (running.get(workerId)?.delete(id) !== true) return;
    giveUnit(id);
    say(workerId);
  };
  o.bus.subscribe((e) => {
    if (e.type === 'worker.result' && !launching.delete(e.id)) giveBack(e.workerId, e.id);
  });
  return {
    forbidFor: (workerId, forbid) => {
      let started = 0;
      const start = (input: unknown, id: string | undefined): string | null => {
        // Its own calls meet this same hook, it runs in the worker's own process and jail, and its tokens are in the
        // turn's bill (`claude-usage.ts`): the one limit on it is a lower one the person set.
        const cap = o.fanOut();
        if (started >= cap) return cap === 0 ? 'your limits let a worker start no sub-agent (fanOut 0)' : `your limits let a worker start at most ${plural(cap, 'sub-agent')} (fanOut)`;
        started += 1;
        // A path with no tool-use id holds its unit until the worker goes, which over-counts and never leaks.
        const key = id ?? `${workerId}:${String(started)}`;
        if (id !== undefined && inBackground(input)) launching.add(id);
        // Lent by the cap the worker's own task met where it was placed (S213): a plan's window never holds a key's worker back.
        const unit = o.fleet.borrow(o.repo, o.ref(workerId).taskId ?? undefined);
        if (unit !== null) lent.set(key, unit);
        running.set(workerId, (running.get(workerId) ?? new Set()).add(key));
        say(workerId);
        return null;
      };
      return (tool, input, id) => {
        if (!startsSubagent(tool)) return forbid(tool, input, id);
        // The same call, ruled on again as it will run (`final-call.ts`), is counted already.
        return id !== undefined && countedAlready(workerId, id, input) ? null : start(input, id);
      };
    },
    running: (workerId) => (running.get(workerId)?.size ?? 0) > 0,
    ended: (workerId, id) => {
      launching.delete(id);
      giveBack(workerId, id);
    },
    gone: (workerId) => {
      const held = running.get(workerId);
      running.delete(workerId);
      if (held === undefined || held.size === 0) return;
      held.forEach((id) => {
        launching.delete(id);
        giveUnit(id);
      });
      say(workerId);
    },
  };
};
