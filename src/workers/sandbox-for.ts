// Whether a worker starts open, with no sandbox: decided here alone, at each start (`pool.ts spawn`).
import type { Mode } from '../core/intent.js';
import { ownWorkOpens } from '../core/setting.js';
import type { WorkerAdapter } from './adapter.js';
import type { detectJailBackend, JailBackend } from './jail.js';

/** A review, or an answer read off the checkout: the sandbox is what keeps the checkout read-only for it. */
type Asked = { readonly mode: Mode; readonly answer?: true | undefined };
export const readsOnly = ({ mode, answer }: Asked): boolean => mode === 'review' || answer === true;

type Start = Asked & { readonly adapter: Pick<WorkerAdapter, 'capability'>; /** Null for a warm spare, which has no task yet. */ readonly taskId: string | null; readonly room?: object | undefined };
type Machine = { readonly jail: JailBackend; readonly repo: string };
const isOpen = (repo: string): boolean => ownWorkOpens('worker', repo);
const mayOpen = ({ capability }: Pick<WorkerAdapter, 'capability'>): boolean => capability.mayOpen === true;
/** Whether that repo's own work may open, by its setting and its adapters now and what this machine was found to confine with
 *  at boot: what work keeps as it is filed (`memory/work-origin.ts`). Where no adapter may, it is told what all other work is. */
export const couldOpen = ({ jail, repo, adapters }: { readonly jail: ReturnType<typeof detectJailBackend>; readonly repo: string; readonly adapters: () => readonly Pick<WorkerAdapter, 'capability'>[] }): boolean =>
  jail.ok && jail.value !== 'off' && isOpen(repo) && adapters().some(mayOpen);

/** A pool's starts. `jail`: what this machine confines a worker with. One that confines nothing (`BRIEFY_JAIL=off`) opens
 *  no worker: it runs work from every sender alike. `traced`: whether a task leads back to a line the user typed at this
 *  machine, and was able to open as it was filed (`memory/work-origin.ts`). */
export const opensOn = (pool: Machine & { readonly traced?: (taskId: string) => boolean }) => (s: Start): boolean =>
  pool.jail !== 'off' && mayOpen(s.adapter) && isOpen(pool.repo) && s.room === undefined && !readsOnly(s) && s.taskId !== null && pool.traced?.(s.taskId) === true;
