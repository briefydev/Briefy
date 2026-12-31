// **A permission card's first line, in plain words**: made only from what Briefy holds of a call as data, its kind and
// where it acts, never from a command's text. What the CLI says the call does is shown after it, as the CLI's words and
// never Briefy's: a friendly description cannot stand before "as you, with no sandbox" or "OUTSIDE the project folder".
import { cliFace } from '../providers/faces.js';
import { secretsHidden } from '../providers/keys.js';
import type { PermissionRequest } from './adapter.js';

/** Where a file call acts (`describe.ts reachOf`). */
export type Place = 'worktree' | 'own' | 'scratch' | 'outside';
/** What a call is, by the tool that makes it. */
type Kind = 'file' | 'read' | 'shell' | 'web';

const FILE_TOOLS: ReadonlySet<string> = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const DOES: Readonly<Record<Kind, string>> = { file: 'Change a file', read: 'Read a file', shell: 'Run a command', web: 'Reach the network' };
const WHERE: Readonly<Record<Place, string>> = { worktree: 'inside the project folder', own: 'in this worker’s own home', scratch: 'in the sandbox’s scratch space', outside: 'OUTSIDE the project folder' };
/** A command starts in a folder and reaches whatever its walls allow: only a jail that holds that very call is a place. */
const IN_SANDBOX = 'Run a command in the sandbox';
/** Said after a plain line made for a call run as the person (`plainAsYou`). */
export const AS_YOU = 'as you, with no sandbox';

/** A call's kind by its tool's name, or null where the name says no kind Briefy knows. */
const kindOf = (tool: string): Kind | null =>
  FILE_TOOLS.has(tool) ? 'file' : tool === 'Read' ? 'read' : tool === 'Bash' ? 'shell' : tool.startsWith('Web') ? 'web' : null;

/** The plain line of a call: a file's by the place it acts in, a command's in the sandbox only where a jail holds it, or
 *  nothing where its kind is not known. */
export const plainOf = (tool: string, place: Place | null, o: { readonly held?: true } = {}): Pick<PermissionRequest, 'plain'> => {
  const kind = kindOf(tool);
  if (kind === null) return {};
  if (kind === 'shell') return { plain: o.held === true ? IN_SANDBOX : DOES.shell };
  return { plain: place === null || kind === 'web' ? DOES[kind] : `${DOES[kind]} ${WHERE[place]}` };
};

/** …once the call is run as the person, outside the sandbox (`worker-launch.ts personal`): its place stays, and the run is
 *  said after it. A line that said the sandbox held it is not this call's. */
export const plainAsYou = (req: Pick<PermissionRequest, 'plain'>): Pick<PermissionRequest, 'plain'> => {
  const plain = req.plain === IN_SANDBOX ? DOES.shell : req.plain;
  return plain === undefined ? {} : { plain: `${plain}, ${AS_YOU}` };
};

/** **A command of the chat's own CLI, by what its call says of where it runs** (`providers/types.ts OwnCall`): in the
 *  sandbox where a jail holds that call, as you where it runs as the person, and else with no place. */
export const commandPlain = (call: { readonly jailed?: true; readonly asYou?: true }): string | undefined => {
  const { plain } = plainOf('Bash', null, call.jailed === true ? { held: true } : {});
  return call.asYou === true ? plainAsYou({ plain }).plain : plain;
};

/** **A push, from what git hands its hook** (`push-ask.ts`): the remote as it is shown, and what the refs do there. */
export const plainPush = (remote: string | null, refs: { readonly sends: number; readonly deletes: number }): string => {
  const to = remote ?? 'a remote whose address is not shown';
  if (refs.sends === 0) return `Delete a branch on ${to}`;
  return refs.deletes === 0 ? `Send commits to ${to}` : `Send commits to ${to}, and delete a branch there`;
};

/** Short enough that the cut mark shows with the words on a narrow card. */
const SAID_CHARS = 100;
/** Format characters, which no one sees: taken out where they stand, so a key they split is one key again. */
const FORMAT = /\p{Cf}/gu;
/** Control characters and line or paragraph separators: a description is one line. */
const BREAKS = /[\p{Cc}\p{Zl}\p{Zp}\s]+/gu;

/** **What the CLI says a call does, as its own words**: the call's `description` field, which the CLI's model wrote. It is
 *  one line, with nothing in it that turns text around and any secret hidden, cut to a length the card says it cut.
 *  `adapter` is the id of the adapter that asks, and the CLI is said by its own name (`providers/index.ts cliFace`);
 *  with none, nothing is said in its place. */
export const cliSaid = (adapter: string | undefined, input: unknown): Pick<PermissionRequest, 'said'> => {
  const raw = typeof input === 'object' && input !== null && 'description' in input ? input.description : undefined;
  if (adapter === undefined || adapter === '' || typeof raw !== 'string') return {};
  const line = secretsHidden(raw.replace(FORMAT, '').replace(BREAKS, ' ')).trim();
  if (line === '') return {};
  return { said: { by: cliFace(adapter).name, text: line.length <= SAID_CHARS ? line : `${line.slice(0, SAID_CHARS)}… (cut: ${String(line.length)} characters in all)` } };
};
