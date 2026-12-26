// Test-only: how many workers and leases are still in memory, and how many each pool holds.
type Kind = 'worker' | 'lease';
type Held = { readonly atWork: number; readonly closing: number; readonly spares: number };

const made: Record<Kind, number> = { worker: 0, lease: 0 };
const seen: Record<Kind, Set<WeakRef<object>>> = { worker: new Set(), lease: new Set() };
const pools = new Set<() => Held>();

/** Held weakly: what is counted here is kept alive by whoever else holds it. */
export const countLive = (kind: Kind, one: object): void => { made[kind] += 1; seen[kind].add(new WeakRef(one)); };
export const countPool = (held: () => Held): void => { pools.add(held); };

const alive = (kind: Kind): number => {
  for (const ref of seen[kind]) if (ref.deref() === undefined) seen[kind].delete(ref);
  return seen[kind].size;
};
/** Read right after a full collection. */
export const liveNow = (): object => {
  const held = [...pools].map((of) => of()), sum = (key: keyof Held): number => held.reduce((n, h) => n + h[key], 0);
  return { workersMade: made.worker, workersAlive: alive('worker'), leasesMade: made.lease, leasesAlive: alive('lease'), poolAtWork: sum('atWork'), poolClosing: sum('closing'), poolSpares: sum('spares') };
};
