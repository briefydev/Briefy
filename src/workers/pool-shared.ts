// What a worker's jail is handed to read though it lies in a hidden folder (`jail.ts shared`), kept beside the pool that
// asks for it (`pool.ts spawn`).
import { homedir } from 'node:os';
import type { SpawnOptions, WorkerAdapter } from './adapter.js';

/** The repo's packs at this spawn, as folders (`workers/packs.ts`): none where the pool was given no reader of them. */
export const packsAt = (packs: (() => readonly string[]) | undefined, { textOnly }: Pick<SpawnOptions, 'textOnly'> = {}): readonly string[] => (textOnly === true ? [] : (packs?.() ?? []));
/** The browser and the tool door a worker is handed, or — its job answered from its own text — neither, nor a server. */
export const reachFor = ({ textOnly }: Pick<SpawnOptions, 'textOnly'>, reach: Pick<SpawnOptions, 'browser' | 'toolBridge'>): Pick<SpawnOptions, 'browser' | 'toolBridge' | 'context'> => (textOnly === true ? { context: [] } : reach);

/** What a worker's jail reads and never writes: a room's own CLI memory for the repo (task rows 52 and 53), the folders
 *  of yours its adapter's CLI reads (`WorkerAdapter.shares`), the packs the repo declares, laid out under Briefy's home,
 *  and — a reviewer's — the store folders of what the reviewed task's checks kept (`harness/kept-shown.ts`). Those are
 *  named apart as well, as `shown`: the reviewer's cards read a look into them as no reach past its checkout
 *  (`describe.ts`), and no other worker is handed any. Nothing is asked of a jail that shares nothing. */
export const sharedWith = (memory: string | null, packs: readonly string[], shown: readonly string[] = [], { shares }: Pick<WorkerAdapter, 'shares'> = {}): { readonly shared?: readonly string[]; readonly shown?: readonly string[] } => {
  const shared = [...(memory === null ? [] : [memory]), ...(shares?.(homedir()) ?? []), ...packs, ...shown];
  return shared.length === 0 ? {} : { shared, ...(shown.length === 0 ? {} : { shown }) };
};
