// What a chat's CLI says beside its turns, said to every window: the timers it set and the work it runs on.
import type { CliTask } from '../core/chat-work.js';
import type { Store } from '../memory/store.js';
import { timersOn, type TimersFolder } from './timers-said.js';
import type { OpenedOn, Provider } from './types.js';

/** The chat's reminders (`timers-said.ts`), and its background work as the CLI lists it: stored, so a window that opens
 *  later reads the list as it stands (`workNow`). */
/** The chat open now in each folder: a session let go for another says its empty list as it closes, which may come
 *  after the new one has said its own. Only the open one speaks; what the one before ran is said over when it opens. */
const speaking = new Map<string, object>();

export const chatHeard = (provider: Provider, o: TimersFolder, on: OpenedOn, why: string): void => {
  provider.timers?.(timersOn(o, on, why));
  const me = {};
  speaking.set(o.folder, me);
  if (workNow(o.store, { folder: o.folder, since: 0 }).length > 0) o.bus.emit({ type: 'chat.work', tasks: [] });
  provider.work?.((tasks) => { if (speaking.get(o.folder) === me) o.bus.emit({ type: 'chat.work', tasks: [...tasks] }); });
};

/** **The chat's background work now**: the newest list this daemon said. One said before it started is of a CLI that
 *  went with the daemon before it. */
export const workNow = (store: Pick<Store, 'recent'>, { folder, since }: { readonly folder: string; readonly since: number }): readonly CliTask[] => {
  const read = store.recent(['chat.work'], 1, folder);
  const [last] = read.ok ? read.value : [];
  return last?.type === 'chat.work' && last.at >= since ? last.tasks : [];
};
