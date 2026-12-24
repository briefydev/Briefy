// Whether a worker starts open, with no sandbox: decided here alone, at each start (`pool.ts spawn`).
import type { Mode } from '../core/intent.js';
import { settingIn } from '../core/setting.js';
import type { WorkerAdapter } from './adapter.js';
import type { JailBackend } from './jail.js';

/** A review, or an answer read off the checkout: the sandbox is what keeps the checkout read-only for it. */
type Asked = { readonly mode: Mode; readonly answer?: true | undefined };
export const readsOnly = ({ mode, answer }: Asked): boolean => mode === 'review' || answer === true;

type Start = Asked & { readonly adapter: Pick<WorkerAdapter, 'capability'>; /** Null for a warm spare, which has no task yet. */ readonly taskId: string | null; readonly room?: object | undefined };
/** A pool's starts. `jail`: what this machine confines a worker with. One that confines nothing (`BRIEFY_JAIL=off`) opens
 *  no worker: it runs work from every sender alike. `traced`: whether a task leads back to a line the user typed at this
 *  machine (`memory/work-origin.ts`). */
export const opensOn = (pool: { readonly jail: JailBackend; readonly repo: string; readonly traced?: (taskId: string) => boolean }) => (s: Start): boolean =>
  pool.jail !== 'off' && s.adapter.capability.mayOpen === true && s.room === undefined && !readsOnly(s)
  && settingIn('ownWork', pool.repo)?.value === 'open' && s.taskId !== null && pool.traced?.(s.taskId) === true;
