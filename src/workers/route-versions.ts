// A route's controls hold on the CLI versions they were tested on (`adapter.ts TESTED_ON`, plan scenario 12). The plan:
// "Unknown or incompatible protocol behavior must surface a capability limitation, preserve work and block the affected
// unattended action." So a task whose worker was spawned on another version says so once on its start line where a
// person is there to answer. Where nobody is asked it says so too, and is held before its first turn only where Briefy's
// own check of the route's controls on that version ran and a control did not hold (the owner, 2026-12-08: a version
// Briefy has not seen, or could not check, is a note; four tasks were held on 2026-12-02 by a check that could not start).
// Where nobody is asked, a Codex exec spawn first takes an installed codex inside its range (`codex.ts unattendedPick`),
// and the start line says which ran instead of which; it is held only where none is inside.
// A version outside the range is proved on the machine it runs on (`proven-versions.ts`, the owner, 2026-11-28): the
// runner has Briefy's own check of the route's controls made before it holds a task (`harness/route-proof.ts`).
import { newer } from '../core/update-check.js';
import { cliVersion } from '../providers/cli-bins.js';
import { TESTED_ON, type AdapterId, type TestedOn } from './adapter.js';
import { provenHere } from './proven-versions.js';

const rangeOf = (t: TestedOn): string => (t.oldest === t.newest ? t.oldest : `${t.oldest} to ${t.newest}`);

/** Where `version` stands against the range: outside it on one side, or null inside it. */
const outside = (t: TestedOn, version: string): 'newer' | 'older' | null => {
  if (newer(version, t.newest)) return 'newer';
  return newer(t.oldest, version) ? 'older' : null;
};

/** The one sentence for a route's worker on `version` (null: its `--version` said none), or '' where the version is
 *  inside the route's tested range or the route has no range. */
const untestedSaid = async (route: AdapterId, version: string | null): Promise<string> => {
  const tested = TESTED_ON[route];
  if (tested === undefined) return '';
  const range = rangeOf(tested);
  if (version === null) return `the ${tested.cli} it runs did not say its version, so Briefy cannot tell whether it is one it was tested on (${range})`;
  const side = outside(tested, version);
  // Outside the shipped range and proved on this machine (`proven-versions.ts`) is tested, as one inside it is.
  return side === null || (await provenHere(route, version)) !== null ? '' : `${tested.cli} ${version} is ${side} than the versions Briefy was tested on (${range})`;
};

/** What a hold's reason opens with: how a held row is told from any other pause (`start-notes.ts carriedOnAsked`). */
export const UNTESTED_HELD = 'on an untested CLI';

/** The way on from a hold, said after the sentence: one a person can take as it reads (the first-run walk, 2026-11-28 —
 *  it said "prove that version and add it to its route's tested range", which no user of Briefy can do). */
const WAY_ON = 'Nobody is asked here, so it does not start on its own. It runs where you can be asked: /mode auto-edits carries it on (a kept "never ask me" holds it too)';

/** What a task's start makes of the CLI its worker was spawned on. `said`: ` · ` and the sentence for its start line, or
 *  ''. `held`: why it does not start — only what the runner's check of the version found (`harness/route-proof.ts`).
 *  `unasked`: nobody is asked here (`never.ts nobodyAskedFor`, the runner's `nobodyAsked`), so that check is owed. */
export type Untested = { readonly said: string; readonly held: string; readonly unasked?: true };
/** The hold of a version whose check found a control that did not hold: `said` is its start-line sentence. */
export const heldUntested = (said: string, why: string): Untested => ({ said: '', held: `${UNTESTED_HELD}:${said.replace(/^ ·/u, '')}. ${WAY_ON}. ${why}` });
const TESTED: Untested = { said: '', held: '' };

type Lease = { readonly adapter: AdapterId; readonly bin?: string | undefined; readonly passedOver?: string | undefined };

/** **Which binary ran, and why** (2026-11-17), where nobody is asked and attended work would have run another, outside
 *  the range (`pool-room.ts binsOf`): said once on the start line, so the version an unattended task ran on is never a
 *  guess. Nothing where the two are the same. */
const ranInside = async (t: TestedOn, lease: Lease & { readonly bin: string }, version: string): Promise<Untested> => {
  if (lease.passedOver === undefined) return TESTED;
  const other = await cliVersion(lease.passedOver);
  return { said: ` · ran ${t.cli} ${version} (${lease.bin}) rather than ${other.ok ? other.value : 'one that did not say its version'} (${lease.passedOver}): nobody is asked here, and this route's controls were tested on ${rangeOf(t)}`, held: '' };
};

/** `lease.bin` is the binary its worker was spawned on (`Leased.bin`); '' or absent for a worker that runs no CLI of its
 *  own. `--version` is asked once per binary update (`cli-bins.ts`, kept per file stamp). */
export const untestedOn = async (lease: Lease, nobodyAsked?: () => boolean): Promise<Untested> => {
  const tested = TESTED_ON[lease.adapter], { bin } = lease;
  if (tested === undefined || bin === undefined || bin === '') return TESTED;
  const said = await cliVersion(bin);
  const sentence = await untestedSaid(lease.adapter, said.ok ? said.value : null);
  if (sentence === '') return said.ok ? ranInside(tested, { ...lease, bin }, said.value) : TESTED;
  return nobodyAsked?.() === true ? { said: ` · ${sentence}`, held: '', unasked: true } : { said: ` · ${sentence}`, held: '' };
};
