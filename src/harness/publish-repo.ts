// `/publish`: Briefy makes the GitHub repo itself, as the developer and outside the jail, since a worker's sandbox cannot
// read `gh`'s config: private by default, the checkout's branch pushed as its first. It leaves the machine, so one card
// asks first, whoever sent the line: typed, the chat's `act`, a script.
import { basename } from 'node:path';
import { unlessCut, type Asked as Answered, type Off } from '../core/cut-off.js';
import { err, ok, type Result } from '../core/result.js';
import { gh as realGh, type Gh } from './gh.js';
import { originOf, whilePublishing } from './goal-publish.js';

type PublishDeps = { readonly gh?: Gh; /** The card, and the answer given on it. */ readonly ask: (text: string, options: readonly string[], answeredOff: (off: Off | undefined) => void) => Promise<string> };
type Asked = { readonly name: string; readonly visibility: 'private' | 'public' };

const VISIBILITY: readonly string[] = ['public', 'private'];
/** `/publish <name> [public]`: one name and at most a visibility; null for anything else. A bare `/publish` makes nothing:
 *  an act that leaves the machine is never the default of a word typed alone. It says what it would make. */
export const publishArgs = (rest: readonly string[]): Asked | null => {
  const words = rest.map((w) => w.trim()).filter((w) => w !== '');
  const names = words.filter((w) => !VISIBILITY.includes(w.toLowerCase()));
  const [name] = names;
  if (name === undefined || names.length > 1 || words.length - names.length > 1) return null;
  return { name, visibility: words.some((w) => w.toLowerCase() === 'public') ? 'public' : 'private' };
};

const PUBLISH = 'create and push', CANCEL = 'cancel';

const already = (origin: string): Result<string, string> => ok(`already published — origin is ${origin}`);

/** The folder's one making of a repo, its origin read again inside: of two yeses at once, the second finds the first's. */
const made = async (d: PublishDeps, cwd: string, { name, visibility, off }: Asked & Answered): Promise<Result<string, string>> => {
  const origin = await originOf(cwd);
  if (!origin.ok) return err(`no repo was made: this folder's origin could not be read: ${origin.error}`);
  if (origin.value !== '') return already(origin.value);
  const said = await unlessCut(off, () => (d.gh ?? realGh)(cwd, ['repo', 'create', name, `--${visibility}`, '--source', cwd, '--remote', 'origin', '--push']));
  if (!said.ok) {
    const now = await originOf(cwd);
    return err(now.ok && now.value !== '' ? `GitHub made ${name}, but pushing this branch to it failed: ${said.error} — push it, then /publish ${name}` : `GitHub did not make ${name}: ${said.error}`);
  }
  const url = said.value.split('\n').map((l) => l.trim()).find((l) => l.startsWith('https://')) ?? name;
  return ok(`published — ${visibility} repo ${url}, this branch pushed as its first`);
};

export const publishRepo = async (d: PublishDeps, cwd: string, rest: readonly string[]): Promise<Result<string, string>> => {
  const origin = await whilePublishing(cwd, () => originOf(cwd));
  if (origin.ok && origin.value !== '') return already(origin.value);
  const asked = publishArgs(rest);
  if (asked === null) return ok(`/publish ${basename(cwd)} makes a private GitHub repository of this folder and pushes this branch — add public for a public one`);
  // The card says exactly what is made, where and from which folder.
  const card = `Create the ${asked.visibility} GitHub repository “${asked.name}” on your account from ${cwd}, and push this branch to it?${asked.visibility === 'public' ? ' Anyone can read a public repository.' : ''}`;
  const by: Answered = {};
  if ((await d.ask(card, [PUBLISH, CANCEL], (off) => { by.off = off; })) !== PUBLISH) return err(`nothing was published: no repository was made for ${cwd}`);
  return whilePublishing(cwd, () => made(d, cwd, { ...asked, off: by.off }));
};
