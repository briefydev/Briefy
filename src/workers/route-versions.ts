// A route's controls hold on the CLI versions they were tested on (`adapter.ts TESTED_ON`, plan scenario 12). The plan:
// "Unknown or incompatible protocol behavior must surface a capability limitation, preserve work and block the affected
// unattended action." So a task whose worker was spawned on another version says so once on its start line where a
// person is there to answer, and so does one nobody is asked on, with what Briefy's own check of the route's controls on
// that version found (`harness/route-proof.ts`). **It is a note, whatever the check found, and never holds the task** (the
// owner, 2026-12-15: a plan out of quota failed the check, and the review stopped on "a version error").
// Where nobody is asked, a Codex exec spawn first takes an installed codex inside its range (`codex.ts unattendedPick`),
// and the start line says which ran instead of which.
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

/** What a task's start makes of the CLI its worker was spawned on. `said`: ` · ` and the sentence for its start line, or
 *  ''. `unasked`: its commands run with no card (the runner's `commandsUnasked`), so the sandbox alone holds them and the check is owed. */
export type Untested = { readonly said: string; readonly unasked?: true; /** Why it does not start: its sandbox let a command out, and no card would ask. */ readonly held?: string };
const TESTED: Untested = { said: '' };

type Lease = { readonly adapter: AdapterId; readonly bin?: string | undefined; readonly passedOver?: string | undefined };

/** **Which binary ran, and why** (2026-11-17), where nobody is asked and attended work would have run another, outside
 *  the range (`pool-room.ts binsOf`): said once on the start line, so the version an unattended task ran on is never a
 *  guess. Nothing where the two are the same. */
const ranInside = async (t: TestedOn, lease: Lease & { readonly bin: string }, version: string): Promise<Untested> => {
  if (lease.passedOver === undefined) return TESTED;
  const other = await cliVersion(lease.passedOver);
  return { said: ` · ran ${t.cli} ${version} (${lease.bin}) rather than ${other.ok ? other.value : 'one that did not say its version'} (${lease.passedOver}): nobody is asked here, and this route's controls were tested on ${rangeOf(t)}` };
};

/** `lease.bin` is the binary its worker was spawned on (`Leased.bin`); '' or absent for a worker that runs no CLI of its
 *  own. `--version` is asked once per binary update (`cli-bins.ts`, kept per file stamp). */
export const untestedOn = async (lease: Lease, commandsUnasked?: () => boolean): Promise<Untested> => {
  const tested = TESTED_ON[lease.adapter], { bin } = lease;
  if (tested === undefined || bin === undefined || bin === '') return TESTED;
  const said = await cliVersion(bin);
  const sentence = await untestedSaid(lease.adapter, said.ok ? said.value : null);
  if (sentence === '') return said.ok ? ranInside(tested, { ...lease, bin }, said.value) : TESTED;
  return commandsUnasked?.() === true ? { said: ` · ${sentence}`, unasked: true } : { said: ` · ${sentence}` };
};
