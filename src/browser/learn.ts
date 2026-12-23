// Learning (2026-09-24, "beat Jev in every area"), both off until the person says `/learn`:
//
// `idle`       while nothing runs on a tab, one site a pass — a site the person's goals go to, with no search routine
//              yet — has its search found in a throwaway browser (`discover.ts`) and kept as a routine: the person's
//              first real search there is one navigate. Every `IDLE_EVERY_MS`, never while a goal or a read runs.
// `decisions`  each plan the planner answers is kept on this machine — the goal, the screen, the steps — one JSON line
//              a plan, `DECISIONS_MB` at most (the older half dropped past it): the data a local picker model is
//              trained on later (jev's 178 ms choice, measured 2026-09-24: small local models are fast enough —
//              58 ms — and not yet right; our own decisions are what would make one right). Never a step that
//              typed a secret, never a plan whose goal asked the person for something.
import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Config } from '../core/config.js';
import { paths } from '../core/paths.js';
import { flowsOn } from '../drive/flows.js';
import type { PlanStep } from '../drive/plan.js';
import { isLoopbackUrl } from '../core/hosts.js';
import type { FlowStore } from '../memory/store-flows.js';
import { discoverSearch, inThrowaway, PROBE } from './discover.js';
import { idleNow } from './read.js';

/** How often an idle pass may run. */
const IDLE_EVERY_MS = 900_000;
/** The sites looked at per pass for one without a search routine. */
const SITES_LOOKED = 20;
/** The decisions kept on disk, at most — two files of half of it: past half, the file so far becomes the older one. */
const DECISIONS_MB = 25;
const ROLL_AT_BYTES = 13_107_200;

export type LearnDeps = {
  readonly config: () => Config;
  readonly save: (patch: Partial<Config>) => Promise<void>;
  readonly store: Pick<FlowStore, 'flowSites' | 'flowsOf' | 'flowOf' | 'keepFlow' | 'flowRan' | 'retireFlow' | 'setFlowModule' | 'flowsOfGoal'>;
  readonly binary: () => Promise<string | null>;
  readonly log: (line: string) => void;
};

let door: LearnDeps | null = null;
/** Sites whose search was looked for in this daemon's life and not found: not looked at again until a restart. */
const tried = new Set<string>();
let timer: ReturnType<typeof setInterval> | null = null;
/** Passes whose throwaway browser is out now. */
let passing = 0;

/** Whether a learning pass is running: work an idle daemon waits for (`harness/idle.ts`), where learning merely on is not. */
export const learning = (): boolean => passing > 0;

const decisionsFile = (): string => join(paths.home, 'learn', 'decisions.jsonl');

/** One plan the planner answered, as the picker's data keeps it. */
export type Decision = { readonly goal: string; readonly where: string; readonly tree: string; readonly text: string; readonly steps: readonly PlanStep[] };

/** A plan kept, when `decisions` is on: one line, appended; the file rolled to its older half past the cap. */
export const decided = (d: Decision): void => {
  if (door?.config().learn.decisions !== true || d.steps.some((s) => s.step === 'ask' || (s.step === 'type' && s.secret !== undefined))) return;
  const file = decisionsFile();
  void (async () => {
    await mkdir(join(paths.home, 'learn'), { recursive: true });
    const size = await stat(file).then((s) => s.size).catch(() => 0);
    if (size > ROLL_AT_BYTES) await rename(file, `${file}.1`).catch(() => undefined);
    await appendFile(file, `${JSON.stringify({ at: Date.now(), ...d })}\n`);
  })().catch(() => undefined);
};

/** The next site with goals and no search routine, not tried in this life — or null. */
const nextSite = (d: LearnDeps): string | null => {
  const sites = d.store.flowSites('browser', SITES_LOOKED);
  if (!sites.ok) return null;
  const searched = (origin: string): boolean => {
    const rows = d.store.flowsOf('browser', origin);
    return rows.ok && rows.value.some((r) => r.pays !== null && r.goal.startsWith('search '));
  };
  return sites.value.find((o) => !tried.has(o) && !isLoopbackUrl(o) && !searched(o)) ?? null;
};

/** One idle pass: one site's search looked for, kept as a routine when found. */
export const learnOnce = async (d: LearnDeps, probe = discoverSearch): Promise<string | null> => {
  const site = nextSite(d);
  if (site === null) return null;
  tried.add(site);
  passing += 1;
  const found = await inThrowaway(d.binary, d.log, (backend) => probe(backend, site)).catch(() => null).finally(() => { passing -= 1; });
  if (found === null) return `learn: ${site} — no search that keeps its words in its address`;
  flowsOn(d.store).put({ hands: 'browser', origin: site, goal: found.goal }, { start: found.start, steps: found.steps, prints: found.steps.map(() => null), requests: [], ended: found.ended });
  return `learn: ${site} — its search is a routine now (${found.ended.replace(PROBE, '{1}')})`;
};

/** The daemon's learning, started at boot: the `/learn` door, and the idle pass on its clock. */
export const startLearning = (d: LearnDeps): void => {
  door = d;
  timer ??= setInterval(() => {
    if (d.config().learn.idle && idleNow()) void learnOnce(d).then((said) => { if (said !== null) d.log(said); });
  }, IDLE_EVERY_MS);
  timer.unref();
};

const said = (c: Config): string => `learning · idle search discovery ${c.learn.idle ? 'on' : 'off'} · decisions ${c.learn.decisions ? `on (${decisionsFile()})` : 'off'} · /learn idle on|off · /learn decisions on|off`;

const WHAT: Readonly<Record<'idle' | 'decisions', string>> = {
  idle: 'while nothing runs, one site you use a pass has its search found in a throwaway browser signed in to nothing, closed and deleted after — your browser, history and logins are never touched',
  decisions: `each plan Briefy makes is kept on this machine (the goal, the screen, the steps) for a local picker later — ${String(DECISIONS_MB)} MB at most, never a secret`,
};

/** `/learn`, `/learn idle on|off`, `/learn decisions on|off`. */
export const learnSaid = async (rest: readonly string[]): Promise<string> => {
  if (door === null) return 'learn: no config in this process';
  const [what, how] = rest;
  if (what === undefined) return said(door.config());
  if ((what !== 'idle' && what !== 'decisions') || (how !== 'on' && how !== 'off')) return `usage: /learn idle on|off · /learn decisions on|off — ${said(door.config())}`;
  await door.save({ learn: { ...door.config().learn, [what]: how === 'on' } });
  return how === 'on' ? `learn ${what} on: ${WHAT[what]}` : `learn ${what} off`;
};
