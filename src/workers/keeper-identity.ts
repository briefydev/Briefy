// A boot probes the holders without claiming them, before removing files or reaping earlier workers. A holder that is
// slow or unreadable no longer stops the boot (scale step 3, `scale.holderTolerant`): it is marked lost, and everything
// it may still use is kept.
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { contactKeeper, lockedBy } from './keeper-contact.js';
import { OLDER, placeOf, PROTOCOL } from './keeper-place.js';

const identity = z.object({ protocol: z.number().int().positive(), pid: z.number().int().positive(), from: z.string().nullable().default(null) });

/** What the boot found: each live holder's pid, the older protocols still holding rooms (`keeper-place.ts OLDER`), and
 *  why any holder is lost — one whose pid could not be read either is `blind`, and nothing is reaped around it. */
export type Holders = { readonly pids: readonly number[]; /** What each live holder runs from (`keeper-snapshot.ts snapshotOf`). */ readonly from: readonly string[]; readonly older: readonly number[]; readonly lost: readonly string[]; readonly blind: boolean };
const NONE: Holders = { pids: [], from: [], older: [], lost: [], blind: false };

type Found = { readonly pid: number; readonly protocol: number; readonly from: string | null } | { readonly lost: string; readonly pid: number | null } | null;
const probe = async (protocol: number): Promise<Found> => {
  const place = placeOf(protocol);
  const answer = await contactKeeper(place, 'identity');
  const read = answer.ok && answer.value !== null ? identity.safeParse(answer.value) : null;
  if (answer.ok && answer.value === null) return null;
  if (read?.success === true && read.data.protocol === protocol) return read.data;
  const locked = await lockedBy(place);
  return { lost: answer.ok ? 'the holder identity is unreadable; its live files were kept' : answer.error, pid: locked.ok ? locked.value : null };
};
const joined = (h: Holders, found: Found): Holders => {
  if (found === null) return h;
  if ('protocol' in found) return { ...h, pids: [...h.pids, found.pid], from: found.from === null ? h.from : [...h.from, found.from], older: found.protocol === PROTOCOL ? h.older : [...h.older, found.protocol] };
  return { ...h, pids: found.pid === null ? h.pids : [...h.pids, found.pid], lost: [...h.lost, found.lost], blind: h.blind || found.pid === null };
};

/** `tolerant` off is the boot before step 3: any doubt stops it, and so does a holder of another protocol. */
const keeperIdentity = async (o: { readonly tolerant: boolean }): Promise<Result<Holders, string>> => {
  const found = await Promise.all([PROTOCOL, ...OLDER].map(probe));
  const holders = found.reduce(joined, NONE);
  if (o.tolerant) return ok(holders);
  const refused = holders.lost[0] ?? (holders.older.length > 0 ? `a room holder of protocol ${String(holders.older[0])} still runs; its live files were kept` : null);
  return refused === null ? ok(holders) : err(refused);
};

/** The boot's probe, each lost holder said in the log. */
export const holdersAtBoot = async (o: { readonly tolerant: boolean; readonly log: (line: string) => void }): Promise<Result<Holders, string>> => {
  const found = await keeperIdentity(o);
  if (found.ok) for (const why of found.value.lost) o.log(`a room holder is lost, the boot goes on without it: ${why}`);
  return found;
};

/** What every holder runs from, so none of it is removed — an error where any holder did not say. */
export const snapshotsInUse = async (): Promise<Result<readonly string[], string>> => {
  const found = await keeperIdentity({ tolerant: true });
  if (!found.ok) return found;
  return found.value.lost.length === 0 ? ok(found.value.from) : err(found.value.lost.join('; '));
};

/** Run folders still used by a holder — or by one that may be — stay through a daemon restart. */
export const keeperFiles = (h: Holders): readonly string[] => h.pids.length === 0 && h.lost.length === 0 ? [] : ['bridge', 'jails', 'answers', 'tmp'];
export const keeperRoots = (h: Holders): readonly number[] => h.pids;

/** Whether a holder ended, and the programs of closed sessions one stays for (`keeper-stop.ts`): none where all ended. */
export type HoldersStopped = { readonly ended: boolean; readonly left: readonly string[] | null };
const stays = z.object({ left: z.array(z.string()) });
/** `briefy stop`: every holder told, the current one and any older one still holding rooms. */
export const stopKeeper = async (o: { readonly force: boolean }): Promise<Result<HoldersStopped, string>> => {
  const answers = await Promise.all([PROTOCOL, ...OLDER].map((protocol) => contactKeeper(placeOf(protocol), 'stop', { ...o, leave: true })));
  const refused = answers.find((a) => !a.ok);
  if (refused !== undefined) return refused;
  const staying = answers.flatMap((a) => { const said = a.ok ? stays.safeParse(a.value) : null; return said?.success === true ? [said.data.left] : []; });
  return ok({ ended: answers.some((a) => a.ok && a.value === 'stopped'), left: staying.length === 0 ? null : [...new Set(staying.flat())] });
};
