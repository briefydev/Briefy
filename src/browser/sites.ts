// Site modules (T8, D3 rung C; compiled since T35): after a goal browses to done, the daemon renders the site's
// module — `$BRIEFY_HOME/sites/<host>.ts`, every kept goal of the site as code (`sites-repo.ts renderModule`)
// — proves it in the fenced child, commits it on the notebook, marks the site's flows with it, and files the
// module's path as a fact of the repo the goal served. No worker: the steps were known before one could start
// (#79, 2026-09-20). Before the module is used, once a day, its `test(ctx)` is shown the site's first screen; a
// module whose test fails is not used and the goal's line says so. A module never runs here: `site-eval.ts`
// runs it in a child under the jail, with no network, and what comes back is parsed with the step schema (B7).
// On a goal healed by the ladder, the module is rendered again — the healed goal's block changes, no other.
// A daemon with no writer — a test that opened none — has no modules: the kept flows serve, as they do on a phone.
import { execFile } from 'node:child_process';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { log } from '../core/log.js';
import { paths } from '../core/paths.js';
import { err, ok, type Result } from '../core/result.js';
import { self } from '../core/runtime.js';
import type { Kept } from '../drive/flows.js';
import type { Sites } from '../drive/keep.js';
import type { PlanStep } from '../drive/plan.js';
import type { Curator } from '../memory/curator.js';
import type { FlowStore } from '../memory/store-flows.js';
import { runningFrom } from '../harness/install.js';
import { workerEnv } from '../workers/env.js';
import { detectJailBackend, jailForCheckout } from '../workers/jail.js';
import { step } from './protocol.js';
import { commitModule, moduleFile, readyRepo, renderModule, revertModule, SITES_DIR } from './sites-repo.js';

/** A module answers in a moment or not at all: it is data with a little logic. */
const EVAL_MS = 5000;
const KB = 1024;
const OUT_BYTES = KB * KB;
const MS_PER_DAY = 86_400_000;
const HANDS = 'browser';

/** The daemon's notebook, from the writer's side: the store the flows are in — read at the call, since a store
 *  can close and open. */
export type Writer = { readonly store: () => FlowStore };

let writer: Writer | null = null;
/** Which day a module's test last passed, by file — and which module, since a render that landed is a new one. */
const tested = new Map<string, string>();
/** Writes to the notebook, one after another: two goals of one site render one file. */
let writing: Promise<void> = Promise.resolve();

/** The daemon's one writer, opened once: the repo made. */
export const openSites = async (w: Writer): Promise<Result<string, string>> => {
  const ready = await readyRepo();
  if (ready.ok) {
    closeSites();
    writer = w;
  }
  return ready;
};

/** No writer, no module tested: a test's end, or a daemon's. */
export const closeSites = (): void => {
  writer = null;
  tested.clear();
};

const runSteps = z.array(step);
const ctxOf = (goal: string, tree: string): string => JSON.stringify({ goal, tree });

/** The module run once in the jailed child: what it printed, parsed. */
const evaluated = (name: string, what: 'test' | 'goal', ctx: string): Promise<Result<unknown, string>> =>
  new Promise((resolve) => {
    const backend = detectJailBackend();
    // The child is this program's own `site-eval` verb, fenced by the jail — off the network, off every process, off
    // Briefy's home and the developer's secrets (`jail.ts`). Bun has no permission model, and the compiled binary has
    // no runner file to hand one (T13), so the home is closed but for the program itself: the jail alone kept a
    // module off the named secrets, and it read any other file of the home. Its packages are named apart, as a
    // worktree links them in from another checkout. Its environment is a worker's: no key the daemon holds.
    const child = self('site-eval', [join(SITES_DIR, name), what, ctx]);
    const cmd = backend.ok ? jailForCheckout(backend.value, SITES_DIR, { writable: [], guarded: [], closed: [runningFrom(), join(runningFrom(), 'node_modules'), process.execPath] }).wrap(child.file, child.args) : child;
    execFile(cmd.file, [...cmd.args], { timeout: EVAL_MS, maxBuffer: OUT_BYTES, cwd: SITES_DIR, env: { ...workerEnv(child.env), BRIEFY_HOME: paths.home } }, (e, stdout, stderr) => {
      if (e !== null) {
        resolve(err(`the site module ${name} did not answer: ${stderr.trim().split('\n').at(-1) ?? e.message}`));
        return;
      }
      try {
        resolve(ok(JSON.parse(stdout)));
      } catch {
        resolve(err(`the site module ${name} answered something that is not JSON`));
      }
    });
  });

const stamp = (file: string): string => `${String(Math.floor(Date.now() / MS_PER_DAY))}:${String(statSync(file).mtimeMs)}`;

/** The module's word on the screen, once a day: null when it holds, else why the module is not used today. */
const testedToday = async (file: string, name: string, goal: string, tree: string): Promise<string | null> => {
  if (tested.get(file) === stamp(file)) return null;
  const said = await evaluated(name, 'test', ctxOf(goal, tree));
  if (!said.ok) return `the site module ${name} failed its test today — ${said.error}; not used, the kept steps ran`;
  if (said.value !== true) return `the site module ${name} failed its test today — test(ctx) said ${JSON.stringify(said.value)}; not used, the kept steps ran`;
  tested.set(file, stamp(file));
  return null;
};

/** The module's steps for a goal, or null and why. */
const moduleSteps = async (kept: Kept, o: { readonly goal: string; readonly tree: string }): Promise<{ readonly steps: readonly PlanStep[] | null; readonly note: string }> => {
  if (kept.module === null) return { steps: null, note: '' };
  const file = join(SITES_DIR, kept.module);
  if (!existsSync(file)) return { steps: null, note: `the site module ${kept.module} is gone; the kept steps ran` };
  const untested = await testedToday(file, kept.module, o.goal, o.tree);
  if (untested !== null) return { steps: null, note: untested };
  const got = await evaluated(kept.module, 'goal', ctxOf(o.goal, o.tree));
  if (!got.ok) return { steps: null, note: `${got.error}; the kept steps ran` };
  const steps = runSteps.safeParse(got.value);
  if (!steps.success || steps.data.length === 0) return { steps: null, note: `the site module ${kept.module} has no steps for “${o.goal}”; the kept steps ran` };
  return { steps: steps.data, note: `the site module ${kept.module}: ${String(steps.data.length)} steps for “${o.goal}”` };
};

/** The goal's steps asked back of the fenced child and held to be exactly the steps given — the same child and
 *  schema the loader uses. Both sides go through the schema: it spells a step's keys in its own order, and the
 *  text of a step is not the step. Null when they are, else why not. */
const disproved = async (file: string, g: Parameters<Sites['write']>[0]): Promise<string | null> => {
  const got = await evaluated(file, 'goal', ctxOf(g.goal, ''));
  if (!got.ok) return got.error;
  const steps = runSteps.safeParse(got.value);
  return steps.success && JSON.stringify(steps.data) === JSON.stringify(runSteps.parse(g.steps)) ? null : 'its steps are not the steps kept';
};

/** The module for a site, rendered and proved: the file written from the site's live flows, proved in the child,
 *  then committed, the site's flows marked, the path filed as a fact. A module that does not prove is put back
 *  and the kept flow serves. Said on the log either way, as the task's filing was. */
const compiled = async (w: Writer, o: { readonly curator: Pick<Curator, 'propose'> }, g: Parameters<Sites['write']>[0]): Promise<void> => {
  const file = moduleFile(g.origin);
  const flows = w.store().flowsOf(HANDS, g.origin);
  if (!flows.ok || flows.value.length === 0) {
    log(`sites: no live flow of ${g.origin} to render — the kept flow serves`);
    return;
  }
  writeFileSync(join(SITES_DIR, file), renderModule(g.origin, flows.value));
  const why = await disproved(file, g);
  if (why !== null) {
    await revertModule(file);
    log(`sites: the module for ${g.origin} did not prove — ${why}; the kept flow serves`);
    return;
  }
  const done = await commitModule(file, g.goal);
  if (!done.ok) {
    log(done.error);
    return;
  }
  for (const f of flows.value) w.store().setFlowModule(f.id, file);
  log(`sites: ${file} ${g.kind === 'fix' ? 'rendered again' : 'rendered'} as ${done.value} — ${String(flows.value.length)} flows of ${g.origin} run from it`);
  o.curator.propose({ text: `the site module for ${g.origin} is ${join(SITES_DIR, file)} — its goals run with no model turn`, kind: 'project', source: 'sites', provenance: 'curator', tags: ['browser'] });
};

/** The sites, for the goals one repo runs: the module's steps, and the render that writes it — or null on a
 *  daemon with no writer. The module's path is filed as a fact of the repo (`project`, the curator's word). */
export const sitesFor = (o: { readonly curator: Pick<Curator, 'propose'> }): Sites | null => {
  const w = writer;
  if (w === null) return null;
  return {
    steps: moduleSteps,
    write: (g) => {
      writing = writing.then(() => compiled(w, o, g)).catch((e: unknown) => {
        log(`sites: the module for ${g.origin} was not written — ${e instanceof Error ? e.message : String(e)}`);
      });
    },
  };
};
