// What a chat's CLI says beside its turns, said to every window: the timers it set and the work it runs on.
import type { CliTask } from '../core/chat-work.js';
import type { Store } from '../memory/store.js';
import { timersOn, type TimersFolder } from './timers-said.js';
import type { OpenedOn, Provider } from './types.js';

/** The chat's reminders (`timers-said.ts`), and its background work as the CLI lists it: stored, so a window that opens
 *  later reads the list as it stands (`workNow`). */
export const chatHeard = (provider: Provider, o: TimersFolder, on: OpenedOn, why: string): void => {
  provider.timers?.(timersOn(o, on, why));
  provider.work?.((tasks) => { o.bus.emit({ type: 'chat.work', tasks: [...tasks] }); });
};

/** **The chat's background work now**: the newest list this daemon said. One said before it started is of a CLI that
 *  went with the daemon before it. */
export const workNow = (store: Pick<Store, 'recent'>, { folder, since }: { readonly folder: string; readonly since: number }): readonly CliTask[] => {
  const read = store.recent(['chat.work'], 1, folder);
  const [last] = read.ok ? read.value : [];
  return last?.type === 'chat.work' && last.at >= since ? last.tasks : [];
};
