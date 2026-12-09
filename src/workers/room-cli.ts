// The CLI a room opens on, checked before anything is cut (rooms P1b, task rows 4 and 5): the developer's own on the
// PATH — a room is their CLI — else one beside this copy; its `--version` read; refused below the oldest version
// every flag a room passes needs, and noted past the newest it was proven on. The CLIs change weekly (the reference's
// A11–A19), so each version is checked when a room opens, never assumed from the last one.
import { newer } from '../core/update-check.js';
import { err, ok, type Result } from '../core/result.js';
import { cliVersion } from '../providers/cli-bins.js';
import type { RoomCli } from './adapter.js';

/** The versions a room is known to run on (R23, dated where each CLI names them). */
export type RoomVersions = { readonly oldest: string; readonly proven: string };

/** The refusal for a CLI older than Briefy needs, one wording for a room and the installed-CLI driver
 *  (`providers/claude-binary.ts`); null at or past `oldest`. Newer ones run: there is no ceiling. */
export const tooOld = (cli: string, version: string, oldest: string, update: string): string | null =>
  newer(oldest, version) ? `${cli} ${version} is older than Briefy needs to drive it (${oldest} or later) — run \`${update}\`` : null;

/** `cli`: its name as you type it; `file`: where it is, or null where it is nowhere; `update`: the command that
 *  updates it, for the refusal. */
export const readyCli = async (o: { readonly cli: string; readonly file: string | null; readonly versions: RoomVersions; readonly update: string }): Promise<Result<RoomCli, string>> => {
  const { cli, file, versions } = o;
  if (file === null) return err(`no ${cli} on your PATH to drive — install it, then /drive ${cli}`);
  const said = await cliVersion(file);
  if (!said.ok) return said;
  const version = said.value;
  const old = tooOld(cli, version, versions.oldest, o.update);
  if (old !== null) return err(`${old}, then /drive ${cli}`);
  return ok({ file, version, note: newer(version, versions.proven) ? `newer than Briefy was proven on (${versions.proven})` : '' });
};

/** A prompt the CLI starts on, on its own command line, after `--` so no word of it is read as a flag: a new
 *  session's first (`/again`), or a session taken up again with your words (`/tell`, the baton). A room reopened
 *  after its program died is given none. */
export const firstPrompt = (o: { readonly first?: string | undefined }): readonly string[] => (o.first === undefined ? [] : ['--', o.first]);

/** What the `+` form chose for a session the room begins (the owner, 2026-10-01): its model, by the CLI's `--model`,
 *  and its effort, by the flag the CLI names it with. A session taken up again keeps its own model, and a model you
 *  chose inside with the CLI's `/model` is never put back (the review, 2026-10-01), so a door passes the model on a new
 *  one only; an effort a resume drops is the door's to pass again (`claude-room.ts roomArgs`). */
export type Chosen = { readonly model?: string | undefined; readonly effort?: string | undefined };
export const chosenFlags = (o: Chosen, effort: (level: string) => readonly string[]): readonly string[] => [...(o.model === undefined ? [] : ['--model', o.model]), ...(o.effort === undefined ? [] : effort(o.effort))];
