// **Which push a yes was for**: the folder, the remote and its address, and each ref sent and where it goes, read of the
// one plain `git push` a command names, and of a push as git starts it. The two are one push only where all of it is the
// same, and where every ref the push replaces commits at is one the command itself asked git to force. A command read any
// less surely than that names none, and its push asks as git starts it.
import { bodiless, gitVerbAt } from '../core/shell-line.js';
import { runsIn } from '../core/shell-pieces.js';
import { daemonGit } from '../workers/daemon-git.js';
import type { Push } from './push-ask.js';

const read = async (cwd: string, args: readonly string[]): Promise<string | null> => {
  const said = await daemonGit(cwd, args);
  return said.ok && said.value.trim() !== '' ? said.value.trim() : null;
};
/** A ref by its whole name, the branch checked out for `HEAD`. */
const whole = async (cwd: string, ref: string): Promise<string> => (ref === 'HEAD' ? await read(cwd, ['symbolic-ref', 'HEAD']) ?? ref : ref.startsWith('refs/') ? ref : `refs/heads/${ref}`);
const one = async (cwd: string, to: { readonly remote: string; readonly url: string }, refs: readonly (readonly [from: string, to: string])[]): Promise<string> =>
  JSON.stringify([await read(cwd, ['rev-parse', '--show-toplevel']), to.remote, to.url, (await Promise.all(refs.map(async (ref) => (await Promise.all(ref.map((r) => whole(cwd, r)))).join(' ')))).sort()]);

type Started = { readonly from: string; readonly had: string; readonly now: string; readonly to: string };
const started = (line: string): Started => { const [from = '', now = '', to = '', had = ''] = line.split(' '); return { from, now, to, had }; };
const NO_COMMIT = /^0+$/u, TAGS = 'refs/tags/';
/** **The refs a push replaces commits at**, by git's own shas and never by the line's flags: what the remote has there is
 *  not in the history of what is sent, or cannot be read. A tag there already is replaced by any other. */
export const replacedBy = async ({ at, refs }: Push): Promise<readonly string[]> => {
  const each = await Promise.all(refs.map(started).map(async ({ now, to, had }) =>
    NO_COMMIT.test(had) || NO_COMMIT.test(now) || (!to.startsWith(TAGS) && (await daemonGit(at, ['--no-replace-objects', 'merge-base', '--is-ancestor', had, now])).ok) ? [] : [to]));
  return each.flat();
};

/** A push by its name, and the refs a command asked git to force there. */
export type Named = { readonly push: string; readonly forced: readonly string[] };
/** Whether this push, as git starts it, is the one named: the same, replacing commits nowhere the command did not ask to. */
export const isPush = async ({ at, remote, url, refs }: Push, replaced: readonly string[]): Promise<(named: Named) => boolean> => {
  const push = await one(at, { remote, url }, refs.map(started).map(({ from, to }) => [from, to]));
  return (named) => named.push === push && replaced.every((ref) => named.forced.includes(ref));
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

/** The one push this command names, or null where it names none, or more than one. */
export const pushNamed = async (command: string, cwd: string): Promise<Named | null> => {
  const words = pushIn(command), sent = words === null ? null : await sends(words.filter((w) => !w.startsWith('-')), cwd);
  const url = sent === null ? null : await read(cwd, ['remote', 'get-url', '--push', sent.remote]);
  if (words === null || sent === null || url === null) return null;
  const all = words.some((w) => FORCE.includes(w)), some = words.filter((w) => w.startsWith(`${LEASE}=`)).map((w) => w.slice(LEASE.length + 1).split(':')[0] ?? '');
  const forced = await Promise.all(sent.refs.map(async (ref) => { const to = fromTo(ref)[1]; return all || ref.startsWith('+') || some.includes(to) ? [await whole(cwd, to)] : []; }));
  return { push: await one(cwd, { remote: sent.remote, url }, sent.refs.map(fromTo)), forced: forced.flat() };
};
