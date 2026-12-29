// **What Briefy billed each of your keys this month** (task row 125): one number per key on the usage card, off the ledger
// every model call already writes — its chat's calls and its workers' (the vendor's own CLI on it too, task row 126) — since the 1st, here. It is Briefy's own use, not
// the balance: no API says what a key has left, so the card points at the vendor's page for that.
import type { Store, UsageRow } from '../memory/store.js';
import { COMPAT } from '../providers/catalog.js'; import { CODEX_ON_KEY } from '../providers/codex-login.js';
import { KEYS, specOf, workersOn, type KeyRow, type KeySpec } from '../providers/keys.js';

const CENTS = 100;

/** What a ledger row, or a call not booked yet, says of where it ran. */
type Ran = Pick<UsageRow, 'path' | 'workerId' | 'claimed'>;

/** The adapter a worker's ledger row ran on: its id less the pool's count (`workers/pool.ts` names `codex-3`). */
export const adapterOfRow = (r: Pick<Ran, 'workerId'>): string => r.workerId.replace(/-\d+$/u, '');

/** A ledger row that ran on this key, by the row's own billing: a chat call of the key's family, one of its workers (a
 *  browser goal of the chat's runs on one, `chat-browse.ts`), or a leg of the plan's own CLI that a key paid for (`claimed`). */
const onKey = (spec: KeySpec, u: Ran): boolean => u.path.startsWith(`${spec.family}:`) || ((u.path === 'worker' || u.path.startsWith('chat-browse:')) && (workersOn(spec).includes(adapterOfRow(u)) || (u.claimed === true && spec.plan.adapter === adapterOfRow(u))));

/** A ledger row that billed a key of any kind: either vendor's, an installed CLI's own, or an endpoint of the developer's (S115). What the
 *  day's token line counts (`spend.ts overDay`); a plan's row, or this machine's, is none of them. */
export const billedAKey = (u: Ran): boolean => KEYS.some((k) => onKey(k, u)) || [COMPAT, CODEX_ON_KEY].some((family) => u.path.startsWith(`${family}:`));
/** …and whose price nobody knows, so it booked $0: the tokens the day's token line counts. A priced row is its dollars'. */
export const unpricedOnKey = (u: UsageRow): boolean => billedAKey(u) && u.costUsd === 0;
/** Whether the claim of a worker of this id is a key's: what the day is held against (S115), read as a row's is. */
export const claimOnAKey = (workerId: string): boolean => billedAKey({ path: 'worker', workerId, claimed: true });

/** The first instant of this month, in this machine's time. */
const monthStart = (now: number): number => {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
};

/** Each key with what Briefy billed it since the 1st; a key you never gave Briefy says nothing. */
export const withSpend = (rows: readonly KeyRow[], store: Pick<Store, 'usage'>, now: number = Date.now()): readonly KeyRow[] => {
  const used = store.usage({ since: monthStart(now) });
  if (!used.ok) return rows;
  return rows.map((k) => {
    if (k.state === 'none') return k;
    const spec = specOf(k.vendor);
    const spent = used.value.filter((u) => onKey(spec, u)).reduce((n, u) => n + u.costUsd, 0);
    return { ...k, spentUsd: Math.round(spent * CENTS) / CENTS };
  });
};
