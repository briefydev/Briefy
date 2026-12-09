// What your own checkout is doing (§12 phase 4). The pane exists so that "can I merge this?" and "what have I
// got uncommitted?" are on screen rather than in a second terminal (R26) — three git reads, no interpretation.
import { gitIn } from '../workers/worktree.js';
import { ok, type Result } from '../core/result.js';
import { saidLines } from '../core/words.js';
import { git } from './git-output.js';

const LOG_LINES = 3;
const DIRTY_SHOWN = 6;

export type RepoState = {
  readonly branch: string;
  /** Paths with something uncommitted in them, and how many more there were. */
  readonly dirty: readonly string[];
  readonly moreDirty: number;
  readonly commits: readonly string[];
  /** Ahead of its upstream by this many, or null when it has none to be ahead of. */
  readonly ahead: number | null;
};

export const repoState = async (repo: string): Promise<Result<RepoState, string>> => {
  const [branch, status, log, upstream] = await Promise.all([
    // `symbolic-ref`, not `rev-parse --abbrev-ref`: the latter fails on a repo with no commits, so a fresh
    // `git init` on `main` was drawn as `(detached)` in the rail and the dock — it is on a branch, just an
    // unborn one. It fails only where HEAD really is detached, which is the one case that word is true (R27).
    gitIn(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
    git(repo, ['--no-optional-locks', 'status', '--porcelain']),
    gitIn(repo, ['log', '-n', String(LOG_LINES), '--format=%h %s']),
    gitIn(repo, ['rev-list', '--count', '@{upstream}..HEAD']),
  ]);
  const dirty = status.ok ? saidLines(status.value).map((l) => l.slice(DIRTY_STATUS_CHARS)) : [];
  return ok({
    branch: branch.ok ? branch.value : '(detached)',
    dirty: dirty.slice(0, DIRTY_SHOWN),
    moreDirty: Math.max(0, dirty.length - DIRTY_SHOWN),
    commits: log.ok ? saidLines(log.value) : [],
    // No upstream is not an error: a task branch usually has none, and "ahead by ?" would be a lie.
    ahead: upstream.ok ? Number(upstream.value.trim()) : null,
  });
};

const DIRTY_STATUS_CHARS = 3;

/** The pane's lines, in the order a developer reads them: where am I, what is uncommitted, what just landed. */
export const repoLines = (s: RepoState): readonly string[] => [
  `${s.branch}${s.ahead === null || s.ahead === 0 ? '' : ` · ${String(s.ahead)} ahead`}${s.dirty.length === 0 ? ' · clean' : ''}`,
  ...s.dirty.map((p) => `  ~ ${p}`),
  ...(s.moreDirty === 0 ? [] : [`  ~ and ${String(s.moreDirty)} more`]),
  ...s.commits.map((c) => `  ${c}`),
];
