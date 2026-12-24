// **Which push a yes was for**: the folder, the remote and its address, and each ref sent and where it goes, read of the
// one plain `git push` a command names, and of a push as git starts it. The two are one push only where all of it is the
// same. A command read any less surely than that names none, and its push asks as git starts it.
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

/** A push as git starts it. */
export const pushStarted = ({ at, remote, url, refs }: Push): Promise<string> => one(at, { remote, url }, refs.map((line) => { const [from = '', , to = ''] = line.split(' '); return [from, to]; }));

/** What a line sends and where: what it names or, where it names no ref, the branch checked out and its usual place. */
const sends = async (words: readonly string[], cwd: string): Promise<{ readonly remote: string; readonly refs: readonly string[] } | null> => {
  const [remote, ...refs] = words;
  if (remote !== undefined && refs.length > 0) return { remote, refs };
  const usual = await read(cwd, ['rev-parse', '--abbrev-ref', '@{push}']), at = usual?.indexOf('/') ?? -1;
  return usual === null || at < 0 ? null : { remote: remote ?? usual.slice(0, at), refs: [`HEAD:${usual.slice(at + 1)}`] };
};
/** The words after the one plain `git push` a command runs, its flags left out, or null where it runs none, or more. */
const pushIn = (command: string): readonly string[] | null => {
  const [push, more] = runsIn(bodiless(command)).filter((run) => run[gitVerbAt(run)] === 'push');
  if (push === undefined || more !== undefined) return null;
  const [git, verb, ...words] = push;
  return git === 'git' && verb === 'push' ? words.filter((w) => !w.startsWith('-')) : null;
};
const fromTo = (spec: string): readonly [string, string] => { const [from = '', to = from] = spec.replace(/^\+/u, '').split(':'); return [from, to]; };

/** The one push this command names, or null where it names none, or more than one. */
export const pushNamed = async (command: string, cwd: string): Promise<string | null> => {
  const words = pushIn(command), sent = words === null ? null : await sends(words, cwd);
  const url = sent === null ? null : await read(cwd, ['remote', 'get-url', '--push', sent.remote]);
  return sent === null || url === null ? null : one(cwd, { remote: sent.remote, url }, sent.refs.map(fromTo));
};
