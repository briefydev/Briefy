// **What a run outside the jail is shown, on Linux.** A run the person allows outside the sandbox runs in a copy of the
// task's folder (`outside-copy.ts`). Bubblewrap can give that run a mount namespace of its own, with the person's
// rights and network: the copy bound over the task folder's own path, so a path into that folder, however the run
// reaches it, reads the copy; and every place the worker's jail writes, and every other worker's (`worker-places.ts`),
// read-only, so what the run changes reaches a worker only through the write-back, which runs in the worker's own
// jail. macOS has no mount namespace for this.
import { within } from '../core/files.js';
import type { Jailed } from './jail.js';
import { placeHomes, writtenRoots } from './worker-places.js';

/** The words each option of a jail's bubblewrap prefix (`jail.ts bwrapArgs`) takes after it. */
const TAKES: Readonly<Record<string, number>> = {
  '--die-with-parent': 0, '--new-session': 0, '--unshare-pid': 0, '--unshare-ipc': 0, '--unshare-net': 0,
  '--dev': 1, '--proc': 1, '--tmpfs': 1, '--dir': 1, '--remount-ro': 1,
  '--bind': 2, '--ro-bind': 2, '--ro-bind-try': 2, '--symlink': 2, '--chmod': 2, '--setenv': 2,
};
const END = '--';
/** The words after a bind's option: where from, then where to. */
const BIND_TO = 2;

/** **Where a bubblewrap jail writes on the host**: each place its prefix binds writable. Its tmpfs mounts are its own
 *  namespace's and reach no other process. An option the table does not know is an error, so no bind is ever missed. */
const writtenBy = (prefix: readonly string[]): readonly string[] => {
  const written: string[] = [];
  for (let at = 0; at < prefix.length && prefix[at] !== END; ) {
    const option = prefix[at] ?? '', takes = TAKES[option];
    if (takes === undefined) throw new TypeError(`a jail prefix option with no known arity: ${option}`);
    const to = prefix[at + BIND_TO];
    if (option === '--bind' && to !== undefined) written.push(to);
    at += 1 + takes;
  }
  return [...new Set(written)];
};


/** The run's own prefix: the host's filesystem as it is, every place in `written` read-only but those the copy covers,
 *  then `copy` bound over `at`, where the run starts. Later mounts cover earlier ones, so a written place that holds `at`
 *  is read-only around it and the copy is writable inside. A written place gone since has nothing to read, so it is
 *  passed over (`-try`) rather than failing the run. */
const viewOf = (written: readonly string[], copy: string, at: string): readonly string[] => [
  '--die-with-parent', '--dev-bind', '/', '/',
  ...written.filter((w) => !within(w, at)).flatMap((w) => ['--ro-bind-try', w, w]),
  '--bind', copy, at, '--chdir', at, END,
];

/** A jail's way to wrap a run outside it in that view, from the jail's own prefix and every worker's places as they
 *  stand when the run starts. */
export const viewingOf = (prefix: readonly string[]): ((copy: string, at: string) => (file: string, args: readonly string[]) => Jailed) => {
  const written = writtenBy(prefix);
  return (copy, at) => {
    const all = [...new Set([...written, ...writtenRoots(), ...placeHomes()])];
    return (file, args) => ({ file: 'bwrap', args: [...viewOf(all, copy, at), file, ...args] });
  };
};
