// Whether a worker starts open, with no sandbox: decided here alone, at each start (`pool.ts spawn`).
import type { EventBus } from '../core/events.js';
import type { Mode } from '../core/intent.js';
import { tryCatch } from '../core/result.js';
import { ownWorkOpens } from '../core/setting.js';
import type { CommandShell, SpawnOptions, WorkerAdapter, WorkerRef } from './adapter.js';
import type { Egress } from './egress.js';
import type { WorkerGitResult, WorkerShells } from './worker-git.js';
import type { detectJailBackend, JailBackend } from './jail.js';

/** A review, or an answer read off the checkout: the sandbox is what keeps the checkout read-only for it. */
type Asked = { readonly mode: Mode; readonly answer?: true | undefined };
export const readsOnly = ({ mode, answer }: Asked): boolean => mode === 'review' || answer === true;

/** What an open worker is started with in the sandbox's place (`tools/worker-launch.ts`). */
export type OpenLaunch = {
  /** Why this git could not ask at a push, or null where it can. */
  readonly unasked: (git: string, shells: WorkerShells) => Promise<string | null>;
  /** What the user is told of the other gits a command could start. */
  readonly others: (folder: string) => Promise<readonly string[]>;
  readonly launch: (cwd: string, onPermission: SpawnOptions['onPermission']) => Pick<SpawnOptions, 'asYou' | 'onPermission'>;
};

type Machine = { readonly jail: JailBackend; readonly repo: string };
const isOpen = (repo: string): boolean => ownWorkOpens('worker', repo);
const mayOpen = ({ capability }: Pick<WorkerAdapter, 'capability'>): boolean => capability.mayOpen !== undefined;
/** Whether that repo's own work may open, by its setting and its adapters now and what this machine was found to confine with
 *  at boot: what work keeps as it is filed (`memory/work-origin.ts`). Where no adapter may, it is told what all other work is. */
export const couldOpen = ({ jail, repo, adapters }: { readonly jail: ReturnType<typeof detectJailBackend>; readonly repo: string; readonly adapters: () => readonly Pick<WorkerAdapter, 'capability'>[] }): boolean =>
  jail.ok && jail.value !== 'off' && isOpen(repo) && adapters().some(mayOpen);

type Start = Asked & { /** Undefined for a name no adapter has. */ readonly adapter: Pick<WorkerAdapter, 'capability'> | undefined; /** Null for a warm spare, which has no task yet. */ readonly taskId: string | null; readonly room?: object | undefined };
/** A pool's starts. `jail`: what this machine confines a worker with. One that confines nothing (`BRIEFY_JAIL=off`) opens
 *  no worker: it runs work from every sender alike. `traced`: whether a task leads back to a line the user typed at this
 *  machine, and was able to open as it was filed (`memory/work-origin.ts`). `open`: absent, no worker opens. */
type Pool = Machine & { readonly bus: EventBus; readonly egress?: Egress; readonly traced?: (taskId: string) => boolean; readonly open?: OpenLaunch };

/** How a worker runs: `run` goes on its lease and to the gate, `launch` into its spawn. An open one is given no proxy. */
type Runs = { readonly run: Pick<WorkerRef, 'open'>; readonly egress: Egress | undefined; readonly launch: (...given: Parameters<OpenLaunch['launch']>) => Partial<ReturnType<OpenLaunch['launch']>> };

/** A room asks its own person, and what only reads stays read-only: neither opens, whoever it is for. */
const kindOpens = (s: Start): boolean => s.room === undefined && !readsOnly(s);

/** Said where a start meets no reading: the user opened their work, or the task became known as theirs, after it began. */
const UNREAD = 'whether git asks at a push is read as a task starts, and this one had started';

/** Said where the shells there are do not hold the one a worker's commands run in. */
const NO_SHELL = 'there is no bash or zsh to read git in, and its commands run in one';

const unaskedOf = (git: WorkerGitResult): string | null => (!git.ok ? git.error : git.value.unasked === undefined ? UNREAD : git.value.unasked);

/** One pool's starts. What its git was last read to do is kept here, so each start that it alone keeps in the sandbox says
 *  why on its task's row, whichever way it came: a claim, a spare taken as it is, a rotation or a reopening. */
export const opensOn = (pool: Pool): {
  /** Whether a claim opens, asked before a spare is taken as it is. */
  readonly opens: (s: Start) => boolean;
  readonly runsOf: (s: Start) => Runs;
  /** The workers' git as `read` has it, asked, before a claim that nothing else keeps in the sandbox, whether it asks at a
   *  push. A rotation and a reopening go by the last reading. */
  readonly readGit: (s: Start, read: (asks?: OpenLaunch['unasked']) => Promise<WorkerGitResult>) => Promise<WorkerGitResult>;
} => {
  /** By the shell commands run in: why no worker opens on this git, or null where one may. */
  const readings = new Map<CommandShell, string | null>();
  /** The reason each task's row last gave, so one start asked about twice, or a rotation, does not repeat it. */
  const said = new Map<string, string>();
  const theirs = ({ taskId }: Start): boolean => pool.jail !== 'off' && isOpen(pool.repo) && taskId !== null && pool.traced?.(taskId) === true;
  // A note that cannot be kept must not stop the start it is about.
  const note = (taskId: string, detail: string): void => { pool.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail }, { onPersistError: 'deliver' }); };
  const tell = (taskId: string, why: string): void => {
    if (said.get(taskId) === why) return;
    said.set(taskId, why);
    note(taskId, `This task runs in Briefy’s sandbox: ${why}`);
  };
  /** The other gits each task's row has named. */
  const named = new Set<string>();
  /** No start waits for this: it changes nothing about how the task runs. */
  const tellOthers = async (taskId: string, open: OpenLaunch): Promise<void> => {
    const found = await tryCatch(() => open.others(pool.repo));
    for (const text of found.ok ? found.value : [`The other gits on the PATH could not be read: ${found.error.message}`]) {
      const key = `${taskId} ${text}`;
      if (!named.has(key)) note(taskId, text);
      named.add(key);
    }
  };
  const launchFor = (s: Start): OpenLaunch | undefined => {
    if (pool.open === undefined || s.adapter === undefined || s.taskId === null || !kindOpens(s) || !theirs(s)) return undefined;
    const { mayOpen } = s.adapter.capability, read = mayOpen === undefined ? undefined : readings.get(mayOpen);
    const why = mayOpen !== undefined ? (read === undefined ? UNREAD : read) : `Briefy cannot run ${s.adapter.capability.id} outside it yet`;
    if (why !== null) { tell(s.taskId, why); return undefined; }
    said.delete(s.taskId);
    return pool.open;
  };
  return {
    opens: (s) => launchFor(s) !== undefined,
    runsOf: (s) => {
      const open = launchFor(s);
      return open === undefined ? { run: {}, egress: pool.egress, launch: () => ({}) } : { run: { open: true }, egress: undefined, launch: open.launch };
    },
    readGit: async (s, read) => {
      const { open } = pool, shell = s.adapter?.capability.mayOpen;
      if (open === undefined || shell === undefined || !kindOpens(s) || !theirs(s)) return read();
      const asks: OpenLaunch['unasked'] = (file, { env, each }) => {
        const own = each.filter((one) => one.shell === shell);
        return own.length === 0 && each.length > 0 ? Promise.resolve(NO_SHELL) : open.unasked(file, { env, each: own });
      };
      const git = await read(asks), why = unaskedOf(git);
      readings.set(shell, why);
      if (why === null && s.taskId !== null) void tellOthers(s.taskId, open);
      return git;
    },
  };
};
