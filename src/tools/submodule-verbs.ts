// **What a submodule line asks for**: `add` and `update` fetch as the user, as a clone does; the rest stay in this repo.
/** git's options of `add` and `update` whose value is the next word (`git submodule -h`). */
const VALUES: ReadonlySet<string> = new Set(['-b', '--branch', '--name', '--reference', '--depth', '--filter', '-j', '--jobs']);
/** The options a plain line takes: each only chooses which submodules, how much of their history, or how much is said. */
const PLAIN: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['add', new Set(['-q', '--quiet', '-b', '--branch', '--name', '--depth', '--'])],
  ['update', new Set(['-q', '--quiet', '--init', '--recursive', '--depth', '-N', '--no-fetch', '--checkout', '--single-branch', '--'])],
]);

/** The subverb, and its words past the options and their values. */
export const submoduleLine = (rest: readonly string[]): { readonly sub: string; readonly words: readonly string[] } => {
  const words = rest.filter((word, at) => !word.startsWith('-') && !VALUES.has(rest[at - 1] ?? ''));
  return { sub: words[0] ?? '', words: words.slice(1) };
};
/** Whether the line fetches from an address, with the user's logins. */
export const submoduleReaches = (rest: readonly string[]): boolean => PLAIN.has(submoduleLine(rest).sub);
/** Whether it is a plain `add` or `update`: no option but those that only choose what comes, and no address that is a program. */
export const submodulePlain = (rest: readonly string[]): boolean => {
  const plain = PLAIN.get(submoduleLine(rest).sub);
  return plain !== undefined && rest.every((word) => (word.startsWith('-') ? plain.has(word) || /^--depth=\d+$/u.test(word) : !word.includes('::')));
};

/** git's own verbs that write at most this repo or a file it is given. What any other verb runs is not known
 *  here, so it asks first. */
export const WRITES: ReadonlySet<string> = new Set(['', 'add', 'am', 'annotate', 'apply', 'archive', 'bisect', 'bugreport', 'bundle', 'check-attr', 'check-mailmap', 'check-ref-format', 'checkout', 'checkout-index',
  'cherry', 'cherry-pick', 'clean', 'column', 'commit', 'commit-graph', 'commit-tree', 'config', 'diagnose', 'diff-files', 'diff-index', 'fast-export', 'fast-import', 'fmt-merge-msg', 'format-patch', 'fsck', 'gc',
  'get-tar-commit-id', 'hash-object', 'help', 'index-pack', 'init', 'init-db', 'interpret-trailers', 'mailinfo', 'mailsplit', 'maintenance', 'merge', 'merge-file', 'merge-tree', 'mktag', 'mktree', 'multi-pack-index',
  'mv', 'pack-objects', 'pack-refs', 'patch-id', 'prune', 'prune-packed', 'range-diff', 'read-tree', 'rebase', 'refs', 'repack', 'replace', 'rerere', 'reset', 'restore', 'revert', 'rm', 'show-branch', 'show-index', 'show-ref',
  'sparse-checkout', 'stage', 'stash', 'stripspace', 'submodule', 'switch', 'symbolic-ref', 'unpack-file', 'unpack-objects', 'update-index', 'update-ref', 'update-server-info', 'var', 'verify-commit', 'verify-pack',
  'verify-tag', 'version', 'whatchanged', 'worktree', 'write-tree', 'branch', 'tag', 'remote', 'reflog', 'notes']);
