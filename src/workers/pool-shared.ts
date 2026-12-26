// What a worker's jail is handed to read though it lies in a hidden folder (`jail.ts shared`), kept beside the pool that
// asks for it (`pool.ts spawn`).
import { log } from '../core/log.js';
import type { Compiled } from '../memory/compile.js';
import type { SpawnOptions, WorkerAdapter } from './adapter.js';
import { seePrograms } from './agent-homes.js';
import type { BrowserAccess } from './browser-tool.js';
import { seeAdministered } from './codex-copy.js';
import { seeInstalled } from './jail-home.js';
import { seeNamed } from './named-folders.js';
import { prepareWorkerShells } from './env.js';
import { jailSpecOf, type Jail, type JailSpec } from './jail.js';
import type { Outside } from './outside.js';
import type { CommitRules } from './rules-files.js';
import { rulesBehind } from './unfaithful.js';
import { writeRulesIn, type Worktree } from './worktree.js';

/** A structured answer uses the review write boundary while retaining its assigned role. */
export type AnswerSession = { readonly answer?: true } & Pick<SpawnOptions, 'textOnly'>;
export const answerSession = ({ answer, textOnly }: { readonly [K in keyof AnswerSession]: AnswerSession[K] | undefined }): AnswerSession => ({ ...(answer === undefined ? {} : { answer }), ...(textOnly === undefined ? {} : { textOnly }) });

/** The repo's packs at this spawn, as folders (`workers/packs.ts`): none where the pool was given no reader of them. */
export const packsAt = (packs: (() => readonly string[]) | undefined, { textOnly }: Pick<SpawnOptions, 'textOnly'> = {}): readonly string[] => (textOnly === true ? [] : (packs?.() ?? []));
type Reach = Pick<SpawnOptions, 'toolBridge'> & { readonly browser: BrowserAccess; /** The run past the sandbox its tools offer. */ readonly outside: Outside };
/** The browser and the tool door a worker is handed, or — its job answered from its own text — neither, nor a server. The
 *  run outside the sandbox is offered while it is `boxed`: with no sandbox there is none to leave. */
export const reachFor = ({ textOnly, boxed }: Pick<SpawnOptions, 'textOnly'> & { readonly boxed: () => boolean }, { toolBridge, browser, outside }: Reach): Pick<SpawnOptions, 'browser' | 'toolBridge' | 'context'> =>
  (textOnly === true ? { context: [] } : { ...(toolBridge === undefined ? {} : { toolBridge }), browser: { ...browser, get outside() { return boxed() ? outside : undefined; } } });

/** What a worker's jail reads and never writes: a room's own CLI memory for the repo (task rows 52 and 53), the folders
 *  of yours its adapter's CLI reads (`yours`, `WorkerAdapter.shares`), the packs the repo declares, laid out under
 *  Briefy's home, and — a reviewer's — the store folders of what the reviewed task's checks kept (`harness/kept-shown.ts`).
 *  Those are named apart as well, as `shown`: the reviewer's cards read a look into them as no reach past its checkout
 *  (`describe.ts`), and no other worker is handed any. Nothing is asked of a jail that shares nothing. */
export const sharedWith = (memory: string | null, packs: readonly string[], shown: readonly string[] = [], yours: readonly string[] = []): Pick<JailSpec, 'shared' | 'shown' | 'yours'> => {
  const shared = [...(memory === null ? [] : [memory]), ...yours, ...packs, ...shown];
  return shared.length === 0 ? {} : { shared, ...(shown.length === 0 ? {} : { shown }), ...(yours.length === 0 ? {} : { yours }) };
};

/** What a spawn's jail is prepared with: its shells, and the folders of yours its adapter's CLI reads. */
export type Prepared = Pick<Jail, 'shells'> & Pick<JailSpec, 'yours'>;

/** The folders of yours an adapter's CLI reads, as they stand now (`WorkerAdapter.shares`): none for one that reads none. */
export const yoursOf = async ({ shares }: Pick<WorkerAdapter, 'shares'>): Promise<Pick<JailSpec, 'yours'>> => {
  const yours = await shares?.() ?? [];
  return yours.length === 0 ? {} : { yours };
};

/** What of yours a jail opens, looked for as the daemon starts and before each worker: the CLIs you keep in a folder you
 *  moved, the programs in your data folder, and what an administrator set for Codex. */
export const seeYours = async (): Promise<void> => { await Promise.all([seePrograms(), seeInstalled(), seeAdministered()]); };

/** **What a spawn's jail is prepared with**, found before it: its shells (`env.ts prepareWorkerShells`), and the folders
 *  of yours its adapter's CLI reads (`yoursOf`). What else a jail opens of yours is looked for again. */
export const preparedFor = async (scratch: string, adapter: Pick<WorkerAdapter, 'shares'>): Promise<Prepared> => {
  const [shells, yours] = await Promise.all([prepareWorkerShells(scratch), yoursOf(adapter), seeYours(), seeNamed()]);
  return { ...shells, ...yours };
};

/** **The same in a new or claimed checkout**, whose rules were written before the looks: written again where a look found
 *  otherwise than they say. Never in a kept checkout, whose files the task may have edited. */
export const preparedIn = async (w: Worktree, adapter: Pick<WorkerAdapter, 'shares'>, o: { readonly scratch: string; readonly rules: Compiled; readonly commit?: CommitRules | null | undefined }): Promise<Prepared> => {
  const prepared = await preparedFor(o.scratch, adapter), written = rulesBehind(w.path) ? await writeRulesIn(w, o.rules, o.commit) : null;
  if (written?.ok === false) log(`the rules in ${w.path} were not brought up to date: ${written.error.message}`);
  return prepared;
};

/** What a respawn on `jail` is prepared with: its shells, and the folders of yours it was handed. */
export const preparedOn = (jail: Jail): Prepared => {
  const yours = jailSpecOf(jail)?.yours;
  return { ...(jail.shells === undefined ? {} : { shells: jail.shells }), ...(yours === undefined ? {} : { yours }) };
};
