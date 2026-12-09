// Sub-agents in the fleet's ceiling (P15). The ceiling is how many things this machine runs at once — memory and
// cores, the smaller (`core/limits.ts machineHolds`) — and a worker with three sub-agents going is four of them:
// four streams of model calls, four sets of shells and builds on the same cores. Nothing counted the three.
//
// **Measured, and it changes the word, not the rule** (2026-09-13): on the headless client a sub-agent is not a
// process. Two ran inside the one client, which went from 217 to 297 MB with both, plus a few MB of shell each.
// So a unit here is a share of the machine's attention and cores, not another ~220 MB — the ceiling still holds,
// and the memory half of it was never what a sub-agent spends.
//
// A unit is taken where the call is made, before the sub-agent starts, and only if one is free: a worker mid-turn
// cannot wait in a queue, so a sub-agent at the ceiling is refused with the reason and the worker does that part
// itself. It is given back when the call's own result arrives, or when the worker goes.
//
// **Two sub-agents whose result is not their end** (R20 pass 8, filed), each held until the worker went — over the
// ceiling, and blocking every later park, since a park waits for sub-agents. Measured on the headless client
// (2026-09-13): one sent to the background returns its result at launch and runs on past the turn, and the stream
// says its end later, by the call's tool-use id; that end is what gives it back (`ended`). One started in a terminal
// someone opened on the session runs inside that terminal's process, whose results nothing relays: it is given back
// when that process goes — closed, or exited by itself (`endingWith`, `terminal-attach.ts`).
import { randomUUID } from 'node:crypto';
import type { EventBus } from '../core/events.js';
import type { Semaphore } from '../core/semaphore.js';
import { plural } from '../core/words.js';
import { AGENT_REFUSAL } from '../core/worker-instructions.js';
import type { Forbid, SpawnOptions, WorkerRef } from './adapter.js';
import { inBackground } from './describe.js';

/** The tools that start a sub-agent, by each route's name: the plan worker's `Task` and `Agent`, and Codex's
 *  `spawn_agent`, which its PreToolUse hook names with its namespace (`collaborationspawn_agent`, measured on CLI 0.166.0,
 *  2026-11-16). Unlisted, a Codex worker's spawn went by uncounted, under a limit whose default is none. And the plan
 *  worker's `Workflow`, a script that "orchestrates multiple subagents" (its own description, CLI 2.1.325). */
const SUBAGENT_TOOLS: ReadonlySet<string> = new Set(['Task', 'Agent', 'Workflow', 'collaborationspawn_agent', 'spawn_agent']);
/** Whether a call starts a sub-agent, on any route. */
export const startsSubagent = (tool: string): boolean => SUBAGENT_TOOLS.has(tool);

/** **A workflow is refused at every fan-out** (decision 5, 2026-11-16: a spawn the budget would allow but cannot meter is
 *  refused). One call "can spawn dozens of agents" (its own description, CLI 2.1.325), and a fan-out unit counts one. */
const WORKFLOW = 'Workflow';
const WORKFLOW_REFUSAL = 'a worker runs no workflow: one workflow can start many agents, and Briefy cannot count them against this task’s budget';
/** Why a start is refused before anything is counted: a workflow always, any sub-agent while the fan-out limit is 0. */
const refusedOutright = (tool: string, cap: number): string | null => (tool === WORKFLOW ? WORKFLOW_REFUSAL : cap === 0 ? AGENT_REFUSAL : null);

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
  readonly fleet: Pick<Semaphore, 'borrow' | 'release' | 'state' | 'here'>;
  /** Sub-agents one worker may start, read at the call (P14). */
  readonly fanOut: () => number;
  readonly ref: (workerId: string) => WorkerRef;
};

/** Which ceiling refused it, in its own numbers. Two can: this repo's own cap — what "run at most 2 workers" in a
 *  repo becomes (`harness/limits.ts`) — and the daemon's. A refusal that quoted the daemon's `2 of 6` when the repo's
 *  `2 of 2` was the one that held is a limit nobody could find (found driving it, 2026-09-13). */
const atCeiling = (fleet: Options['fleet'], repo: string): string => {
  const all = fleet.state();
  if (all.taken >= all.limit) return `the fleet is at its ceiling — ${String(all.taken)} of ${String(all.limit)} running`;
  const here = fleet.here(repo);
  return `this repo is at its ceiling — ${String(here.running)} of ${String(here.limit)} running here`;
};

export const createSubagents = (o: Options): Subagents => {
  /** The sub-agents each worker has running, by the tool-use id of the call that started each one. */
  const running = new Map<string, Set<string>>();
  /** Background sub-agents whose launch result is still to come: that result is not their end. */
  const launching = new Set<string>();
  const say = (workerId: string): void => {
    o.bus.emit({ type: 'worker.subagents', taskId: o.ref(workerId).taskId ?? '', workerId, running: running.get(workerId)?.size ?? 0 });
    o.bus.emit({ type: 'wip.changed', ...o.fleet.state() });
  };
  const giveBack = (workerId: string, id: string): void => {
    if (running.get(workerId)?.delete(id) !== true) return;
    o.fleet.release(o.repo);
    say(workerId);
  };
  o.bus.subscribe((e) => {
    if (e.type === 'worker.result' && !launching.delete(e.id)) giveBack(e.workerId, e.id);
  });
  return {
    forbidFor: (workerId, forbid) => {
      let started = 0;
      return (tool, input, id) => {
        if (!startsSubagent(tool)) return forbid(tool, input, id);
        // **None, by default** (tasks 2026-09-17 row 9): #77 started one inside its own session, the count here went
        // 1→0 at once while it kept running, and its cost and its calls were outside every gate. A capability a
        // worker holds is typed, observable and revocable (the design's table) and this one is none of the three —
        // so the headless worker is not offered the tool (`disallowedTools`), and the hook that sees every call
        // refuses it while the fan-out limit is 0. A limit raised above 0 offers it again, counted, on the terminal.
        const cap = o.fanOut();
        const refused = refusedOutright(tool, cap);
        if (refused !== null) return refused;
        started += 1;
        if (started > cap) return `fan-out budget: at most ${plural(cap, 'subagent')} per worker`;
        // Lent by the cap the worker's own task met where it was placed (S213): a plan's window never holds a key's worker back.
        if (!o.fleet.borrow(o.repo, o.ref(workerId).taskId ?? undefined)) {
          started -= 1;
          return `${atCeiling(o.fleet, o.repo)}: do this part yourself rather than in a sub-agent`;
        }
        // A path with no tool-use id holds its unit until the worker goes, which over-counts and never leaks.
        const key = id ?? `${workerId}:${String(started)}`;
        if (id !== undefined && inBackground(input)) launching.add(id);
        running.set(workerId, (running.get(workerId) ?? new Set()).add(key));
        say(workerId);
        return null;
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
        o.fleet.release(o.repo);
      });
      say(workerId);
    },
  };
};
