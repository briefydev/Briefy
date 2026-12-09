// **Briefy makes the GitHub repo itself** (the owner's speed drive, 2026-09-25: "make briefy do everything like creating
// a repo on github"). The chat said "my github tool is read-only … run `gh repo create` yourself", and the plan had
// already promised the step to a worker whose sandbox cannot read `gh`'s config at all. It is Briefy's own act, as
// the developer, outside the jail: a private repo by default, named after the folder unless named, the checkout's
// branch pushed as its first. Judged as a push — "never push" stops it, as it stops every push of Briefy's.
import { basename } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import type { Asker } from './ask.js';
import { gh as realGh, type Gh } from './gh.js';
import { nowPublished, originOf, whilePublishing } from './goal-publish.js';
import { captureOwnPermission, type OwnPermission } from './judge.js';
import type { Store } from '../memory/store.js';

type PublishDeps = { readonly store: Store; readonly asker?: Asker; readonly gh?: Gh };

/** `/publish <name> [public]`: the words after the command, read as a name and a visibility; null with no name. **A
 *  bare `/publish` makes nothing** — an act that leaves the machine is never the default of a word typed alone (and
 *  "every command answers in words" runs each one bare): it says what it would make, with the folder's name. */
export const publishArgs = (rest: readonly string[]): { readonly name: string; readonly visibility: 'private' | 'public' } | null => {
  const words = rest.map((w) => w.trim()).filter((w) => w !== '');
  const visibility = words.some((w) => w.toLowerCase() === 'public') ? 'public' : 'private';
  const name = words.find((w) => !['public', 'private'].includes(w.toLowerCase()));
  return name === undefined ? null : { name, visibility };
};

/** What the rules are asked about: one sentence, so a rule read before the card is the rule `/publish` is held to. */
export const repoAct = (name: string, visibility: string): string => `a new ${visibility} GitHub repository ${name}`;

const already = (cwd: string, origin: string): Result<string, string> => {
  nowPublished(cwd);
  return ok(`already published — origin is ${origin}`);
};

/** The folder's one making of a repo, its origin read again inside: of two yeses at once, the second finds the first's.
 *  `allowed`: the yes it was given, good only under the rules it was given under — its turn may come long after, and a
 *  "never push" said meanwhile was passed. */
const made = async (d: PublishDeps, cwd: string, { name, visibility }: NonNullable<ReturnType<typeof publishArgs>>, allowed: OwnPermission): Promise<Result<string, string>> => {
  const origin = await originOf(cwd);
  if (!origin.ok) return err(`no repo was made: this folder's origin could not be read: ${origin.error}`);
  if (origin.value !== '') return already(cwd, origin.value);
  const still = allowed.current();
  if (!still.ok) return err(`no repo was made: ${still.error}`);
  const said = await (d.gh ?? realGh)(cwd, ['repo', 'create', name, `--${visibility}`, '--source', cwd, '--remote', 'origin', '--push']);
  if (!said.ok) {
    const now = await originOf(cwd);
    return err(now.ok && now.value !== '' ? `GitHub made ${name}, but pushing this branch to it failed: ${said.error} — push it, then /publish ${name}` : `GitHub did not make ${name}: ${said.error}`);
  }
  nowPublished(cwd);
  const url = said.value.split('\n').map((l) => l.trim()).find((l) => l.startsWith('https://')) ?? name;
  return ok(`published — ${visibility} repo ${url}, this branch pushed as its first`);
};

export const publishRepo = async (d: PublishDeps, cwd: string, rest: readonly string[]): Promise<Result<string, string>> => {
  const origin = await whilePublishing(cwd, () => originOf(cwd));
  if (origin.ok && origin.value !== '') return already(cwd, origin.value);
  const asked = publishArgs(rest);
  if (asked === null) return ok(`/publish ${basename(cwd)} makes a private GitHub repository of this folder and pushes this branch — add public for a public one`);
  // Outside the turn: a rule's own card may stand for days, and a landing waits for the turn to end.
  const allowed = await captureOwnPermission({ store: d.store, ...(d.asker === undefined ? {} : { asker: d.asker }) }, 'push', repoAct(asked.name, asked.visibility));
  return allowed.ok ? whilePublishing(cwd, () => made(d, cwd, asked, allowed.value)) : allowed;
};
