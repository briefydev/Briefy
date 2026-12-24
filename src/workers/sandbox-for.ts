// Whether a worker starts open, with no sandbox: decided here alone, at each start (`pool.ts spawn`).
import type { Mode } from '../core/intent.js';
import { settingIn } from '../core/setting.js';
import type { WorkerAdapter } from './adapter.js';
import type { detectJailBackend, JailBackend } from './jail.js';

/** A review, or an answer read off the checkout: the sandbox is what keeps the checkout read-only for it. */
type Asked = { readonly mode: Mode; readonly answer?: true | undefined };
export const readsOnly = ({ mode, answer }: Asked): boolean => mode === 'review' || answer === true;

type Start = Asked & { readonly adapter: Pick<WorkerAdapter, 'capability'>; /** Null for a warm spare, which has no task yet. */ readonly taskId: string | null; readonly room?: object | undefined };
type Machine = { readonly jail: JailBackend; readonly repo: string };
const isOpen = (repo: string): boolean => settingIn('ownWork', repo)?.value === 'open';
/** Whether that repo's own work may open, by its setting now and what this machine was found to confine with at boot: what work keeps as it is filed
 *  (`memory/work-origin.ts`). Which adapter could is asked at each start, for it may be installed or signed in to since. */
export const couldOpen = ({ jail, repo }: { readonly jail: ReturnType<typeof detectJailBackend>; readonly repo: string }): boolean => jail.ok && jail.value !== 'off' && isOpen(repo);

/** A pool's starts. `jail`: what this machine confines a worker with. One that confines nothing (`BRIEFY_JAIL=off`) opens
 *  no worker: it runs work from every sender alike. `traced`: whether a task leads back to a line the user typed at this
 *  machine, and was able to open as it was filed (`memory/work-origin.ts`). */
export const opensOn = (pool: Machine & { readonly traced?: (taskId: string) => boolean }) => (s: Start): boolean =>
  pool.jail !== 'off' && s.adapter.capability.mayOpen === true && isOpen(pool.repo) && s.room === undefined && !readsOnly(s) && s.taskId !== null && pool.traced?.(s.taskId) === true;
