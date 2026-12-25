// **Which push a yes was for**: the folder, the remote and its address, and each ref sent and where it goes, read of the
// one plain `git push` a command names, and of a push as git starts it. The two are one push only where all of it is the
// same, and where every ref the push replaces commits at is one the command itself asked git to force. A command read any
// less surely than that names none, and its push asks as git starts it.
import { shownAddress } from '../core/git-address.js';
import { bodiless, gitVerbAt } from '../core/shell-line.js';
import { commandsOf, foldersOf, runsIn } from '../core/shell-pieces.js';
import { daemonGit } from '../workers/daemon-git.js';
import { gitPublishes, linesIn } from './hard-limit.js';
import type { Push } from './push-ask.js';

/** No answer in this long is none: a remote that cannot be reached holds no card up. */
const READ_MS = 5_000;
const read = async (cwd: string, args: readonly string[]): Promise<string | null> => {
  const said = await daemonGit(cwd, args, { timeout: READ_MS });
  return said.ok && said.value.trim() !== '' ? said.value.trim() : null;
};
/** A ref by its whole name, the branch checked out for `HEAD`. */
const whole = async (cwd: string, ref: string): Promise<string> => (ref === 'HEAD' ? await read(cwd, ['symbolic-ref', 'HEAD']) ?? ref : ref.startsWith('refs/') ? ref : `${HEADS}${ref}`);
const one = async (cwd: string, to: { readonly remote: string | null; readonly url: string }, refs: readonly (readonly [from: string, to: string])[]): Promise<string> =>
  JSON.stringify([await read(cwd, ['rev-parse', '--show-toplevel']), to.remote, to.url, (await Promise.all(refs.map(async (ref) => (await Promise.all(ref.map((r) => whole(cwd, r)))).join(' ')))).sort()]);

type Started = { readonly from: string; readonly had: string; readonly now: string; readonly to: string };
const started = (line: string): Started => { const [from = '', now = '', to = '', had = ''] = line.split(' '); return { from, now, to, had }; };
const NO_COMMIT = /^0+$/u, HEADS = 'refs/heads/', TAGS = 'refs/tags/';
/** **The refs a push replaces commits at**, by git's own shas and never by the line's flags: what the remote has there is
 *  not in the history of what is sent, or cannot be read. A tag there already is replaced by any other. */
export const replacedBy = async ({ at, refs }: Push): Promise<readonly string[]> => {
  const each = await Promise.all(refs.map(started).map(async ({ now, to, had }) =>
    NO_COMMIT.test(had) || NO_COMMIT.test(now) || (!to.startsWith(TAGS) && (await daemonGit(at, ['--no-replace-objects', 'merge-base', '--is-ancestor', had, now])).ok) ? [] : [to]));
  return each.flat();
};

/** A ref a command asked git to force, and what the remote was last seen to hold there: a branch as this folder last saw it,
 *  a tag, which no folder keeps the remote's of, as the remote says now. Null where neither is known. */
type Forced = { readonly ref: string; readonly at: string | null };
/** A push by its name, and what a command asked git to force there. */
export type Named = { readonly push: string; /** As git has it: never shown. */ readonly to: string; readonly forced: readonly Forced[] };
const SHORT = 7;
/** What a command's card says of the commits it may replace: the ones the yes is for. */
export const forcedSaid = ({ forced }: Named): string => (forced.length === 0 ? '' : `, and may replace commits on the remote at ${forced.map(({ ref, at }) => `${ref}${at === null ? '' : ` (last seen at ${at.slice(0, SHORT)})`}`).join(', ')}`);
/** Whether this push, as git starts it, is the one named: the same, replacing no commit but those its card named, so a remote moved since asks again. */
const isPush = async ({ at, remote, to: url, refs }: Push, replaced: readonly string[]): Promise<(named: Named) => boolean> => {
  const sent = refs.map(started), had = new Map(sent.map((r) => [r.to, r.had]));
  const push = await one(at, { remote, url }, sent.map(({ from, to }) => [from, to]));
  return (named) => named.push === push && replaced.every((ref) => named.forced.some((f) => f.ref === ref && f.at === had.get(ref)));
};

/** Whether this push is one a command in hand was given a yes for, kept by the command's call: spent by asking. */
export const spends = async (given: Map<string, Named>, push: Push, replaced: readonly string[]): Promise<boolean> => {
  const is = await isPush(push, replaced), id = [...given].find(([, one]) => is(one))?.[0];
  return id !== undefined && given.delete(id);
};

/** What a line sends and where: what it names or, where it names no ref, the branch checked out and its usual place. */
const sends = async (words: readonly string[], cwd: string): Promise<{ readonly remote: string; readonly refs: readonly string[] } | null> => {
  const [remote, ...refs] = words;
  if (remote !== undefined && refs.length > 0) return { remote, refs };
  const usual = await read(cwd, ['rev-parse', '--abbrev-ref', '@{push}']), at = usual?.indexOf('/') ?? -1;
  return usual === null || at < 0 ? null : { remote: remote ?? usual.slice(0, at), refs: [`HEAD:${usual.slice(at + 1)}`] };
};
/** What follows the one plain `git push` a command runs, or null where it runs none, or more. */
const pushIn = (command: string): readonly string[] | null => {
  const [push, more] = runsIn(bodiless(command)).filter((run) => run[gitVerbAt(run)] === 'push');
  if (push === undefined || more !== undefined) return null;
  const [git, verb, ...words] = push;
  return git === 'git' && verb === 'push' ? words : null;
};
const LEASE = '--force-with-lease', FORCE: readonly string[] = ['-f', '--force', LEASE];
const fromTo = (spec: string): readonly [string, string] => { const [from = '', to = from] = spec.replace(/^\+/u, '').split(':'); return [from, to]; };

const seenAt = async (cwd: string, remote: string, ref: string): Promise<Forced> => {
  const said = await read(cwd, ref.startsWith(HEADS) ? ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${ref.slice(HEADS.length)}`] : ['ls-remote', '--', remote, ref]);
  return { ref, at: said?.split(/\s/u)[0] ?? null };
};

/** The one push this command names in this folder, or null where it names none, or more than one. */
const namedIn = async (command: string, cwd: string): Promise<Named | null> => {
  const words = pushIn(command), sent = words === null ? null : await sends(words.filter((w) => !w.startsWith('-')), cwd);
  const url = sent === null ? null : await read(cwd, ['remote', 'get-url', '--push', sent.remote]);
  // Its card could not say where it goes, so git's own ask at the push does.
  if (words === null || sent === null || url === null || shownAddress(url) === null) return null;
  const all = words.some((w) => FORCE.includes(w)), some = words.filter((w) => w.startsWith(`${LEASE}=`)).map((w) => w.slice(LEASE.length + 1).split(':')[0] ?? '');
  const forced = await Promise.all(sent.refs.map(async (ref) => { const to = fromTo(ref)[1]; return all || ref.startsWith('+') || some.includes(to) ? [await seenAt(cwd, sent.remote, await whole(cwd, to))] : []; }));
  return { push: await one(cwd, { remote: shownAddress(sent.remote) ?? sent.remote, url }, sent.refs.map(fromTo)), to: url, forced: forced.flat() };
};

/** The one push this command names, whichever folder a `cd` in it leaves it in; null where that is not one and the same, so
 *  its card says nothing of another repo's commits and git asks as the push starts. */
export const pushNamed = async (command: string, cwd: string): Promise<Named | null> => {
  const [first = null, ...rest] = await Promise.all(foldersOf(cwd, [bodiless(command)]).map((dir) => namedIn(command, dir)));
  return rest.every((named) => named?.push === first?.push) ? first : null;
};

/** Every git a command runs, in the lines inside it too. */
const gitsIn = (command: string): readonly (readonly string[])[] =>
  linesIn(command).flatMap((line) => commandsOf(line).flatMap(({ from, to }) => runsIn(line.slice(from, to)).filter((run) => run[0]?.split('/').at(-1) === 'git')));
/** Whether a git this command runs sends work elsewhere. */
export const sendsWork = (command: string): boolean => gitsIn(command).some(gitPublishes);
/** git's config for hooks, or a file of config it reads too, given before the verb. */
const HOOK_CONFIG = /^(?:--config-env=)?(?:(?:hook|include|includeif)\.|core\.hookspath(?:=|$))/iu;
/** The variables git reads config from. */
const CONFIG_VARIABLE = /GIT_CONFIG_(?:COUNT|PARAMETERS|(?:KEY|VALUE)_\d+)(?!\w)/u;
/** Whether a yes to this command may last: no git it names sends work elsewhere or is given config for its hooks, and no
 *  word of it names a variable git reads config from. */
export const mayLast = (command: string): boolean =>
  !gitsIn(command).some((run) => gitPublishes(run) || run.slice(0, gitVerbAt(run)).some((w) => HOOK_CONFIG.test(w)))
  && !linesIn(command).some((line) => commandsOf(line).some(({ words }) => words.some(({ said }) => CONFIG_VARIABLE.test(said))));
