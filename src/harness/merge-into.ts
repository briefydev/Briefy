// **Work lands where your setting says** (task row 93). A target branch of dev (`into`) holds whatever branch your
// checkout is on. On dev, the merge is the one it always was (`results.ts`). Anywhere else the work lands on dev and your
// checkout is never touched — so a full-auto merge, with nobody there to switch branches, lands where the setting says
// instead of stopping, or landing on whatever branch you happen to stand on.
//
// One move that never leaves a half-landed branch: the merge is written as a tree (`git merge-tree --write-tree`), made a
// commit on dev, held to the repo's own gate (`merge-after.ts ranIn`), and only then does dev move, by compare-and-swap. What it cannot do without your checkout it says, with the way there:
// a rebase, a conflict, and a branch that changes `.briefy.json`, whose change to the team's gate is weighed in your
// checkout (`declared-ratchet.ts`).
//
// **The merge in your checkout is made the same way round**: in a trial — a throwaway checkout of your branch's tip
// (`throwaway.ts checkoutAt`) — held to the gate there, and your branch moves up to it, fast-forward, only once it is green.
import { err, mapOk, ok, tryCatch, type Git, type Result } from '../core/result.js';
import type { MergeWay } from '../core/prefer.js';
import { settingIn } from '../core/setting.js';
import { plural } from '../core/words.js';
import { daemonGit } from '../workers/daemon-git.js';
import { tipOf } from '../workers/branch-history.js';
import { shortHash } from './identity.js';
import { reachingAs } from '../workers/check-door.js';
import { ensureCommitIdentity } from '../workers/worktree.js';
import { carriedOf } from '../workers/coauthor.js';
import { DECLARATION, declaredChecks } from './checks.js';
import { creditOf, uncredited, withCredit, withTrailers } from './credit.js';
import { checksLine, gatedRecord, ranIn, type Gated } from './merge-after.js';
import { toQueue } from './merge-queue.js';
import { lacking } from '../workers/check-packages.js';
import { checkoutAt } from './throwaway.js';
import { writeTaskBriefAt } from '../workers/rules-files.js';
import { secretLanding } from '../workers/landed-secrets.js';
import { secretsHidden } from '../providers/keys.js';
import { landWork, wayFor, worded, type Gits, type Landable, type Landed } from './merge-way.js'; import { leftAsWas } from '../core/declared-keep.js';
import { namesOf } from '../core/changes.js';

/** The branch your setting lands work on, where it is not the one your checkout is on: null where none is set, or where
 *  your checkout stands on it already — that merge is the usual one. A branch this repo does not have is said, not guessed. */
export const elsewhereOf = async (git: Git, repo: string): Promise<Result<string | null, string>> => {
  const into = settingIn('into', repo);
  if (into === null) return ok(null);
  const here = await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (here.ok && here.value.trim() === into.value) return ok(null);
  const known = await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${into.value}`]);
  return known.ok ? ok(into.value) : err(`your setting says merge into ${into.value}, and this repo has no branch ${into.value} — make it, or change the target branch in /settings`);
};

/** What holds the merge back now, asked once the gate is green and before the branch moves (`merge-wait.ts stillClear`):
 *  null where nothing does. `made` is the commit the branch is about to move to. */
type Still = (made?: string) => string | null | Promise<string | null>;
/** Told the project's checks that were red on the merged tree, and the branch the merge was going into. */
type OnRed = (into: string, checks: readonly string[], tip: string) => void;

/** What one landing needs: the branch, the task's number and name, where it goes, how, the commit's words, and what is
 *  asked last. */
export type Landing = { readonly branch: string; readonly id: string; readonly label: string; readonly into: string; readonly way: MergeWay; readonly message: string; readonly still: Still; readonly brief?: string | null; /** The merge queue's branch the gated merge goes to instead of `into` moving (`merge-queue.ts`); absent, none. */ readonly queue?: string | null; /** The work's own checkout. */ readonly own?: string | null | undefined; readonly onRed?: OnRed | undefined };

/** Where work landed, as one answer whichever way it went: the paths, the commit, the gate's line and its record (S2) — and, for a merge in your
 *  checkout, the declaration's move and the worker's own version of it (`declared-ratchet.ts`); none past it. */
type Placed = Landed & { readonly sha: string; readonly line: string; readonly gated: Gated | undefined; /** Yours kept, the merge left your tree as it was: no commit, branch, gate or queue. */ readonly nothing?: true };
/** …and, said on the merge's own line, why Briefy's co-author line stayed out where the credit allowed it (`credit.ts
 *  uncredited`); '' where it did not. */
export type Landed2 = Placed & { readonly omitted: string };

const redOr = (red: readonly string[]): string => (red.length > 0 ? 'red' : 'not checked');
/** **The merge, held to the gate before `into` moves** (S121): a secret it would land (`landed-secrets.ts`), the repo's own checks as `into` declared them at `tip` — never
 *  the ones the branch brought — on the merge `sha` (`merge-after.ts ranIn`), then what holds it back now, and only then
 *  `move`. A red check or a blocker leaves `into` where it was; nothing is reverted, because nothing landed. Green, the gate's
 *  line and its record of the commit it vouched for (`merge-after.ts gatedRecord`, S2) — none where no check ran.
 *
 *  **A merge the queue takes is checked once, by the queue**, on the whole suite. Queued, the trial merge (a conflict) and
 *  the blockers (`still`) still hold it; the gate is the queue's. */
const gated = async (git: Git, repo: string, g: { readonly id: string; readonly label: string; readonly into: string; readonly tip: string; readonly sha: string; readonly still: Still; readonly queued: boolean; readonly own?: string | null | undefined; readonly onRed?: OnRed | undefined; readonly move: () => Promise<Result<string, string>> }): Promise<Result<{ readonly line: string; readonly gated: Gated | undefined }, string>> => {
  const secret = await secretLanding(git, repo, [`${g.tip}..${g.sha}`]);
  if (secret !== null) return err(`${g.label} did not merge into ${g.into}: ${secret}; nothing landed`);
  const contract = g.queued ? null : await declaredChecks(repo, g.tip);
  const ran = contract === null || contract.checks.length === 0 ? [] : await reachingAs(repo, g.id, () => ranIn(git, repo, { sha: g.sha, from: g.tip, checks: contract.checks, own: g.own }));
  // Only the checks the project declared run here, and one that did not pass holds the merge back.
  const failed = ran.filter((c) => !c.ok), red = failed.filter((c) => !lacking(c)).map((c) => c.name);
  if (red.length > 0) g.onRed?.(g.into, red, g.tip);
  if (failed.length > 0) return err(`${g.label} did not merge into ${g.into}: ${redOr(red)} on the merged tree — ${checksLine(ran)}; nothing landed`);
  const held = await g.still(g.sha);
  if (held !== null) return err(`${g.label} did not merge: ${held}; nothing landed`);
  const moved = await g.move();
  return moved.ok ? ok({ line: checksLine(ran), gated: await gatedRecord(git, repo, { sha: g.sha, contractAt: g.tip, ran }) }) : moved;
};

/** Where your checkout stands: its branch — `HEAD` where it is detached, which a merge here lands on as it always did —
 *  and the commit under it. */
const standing = async (git: Git, repo: string): Promise<Result<{ readonly on: string; readonly at: string }, string>> => {
  const [on, at] = await Promise.all([git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']), git(repo, ['rev-parse', 'HEAD'])]);
  if (!on.ok) return on;
  return at.ok ? ok({ on: on.value.trim(), at: at.value.trim() }) : at;
};

/** Your checkout's branch up to the merge, fast-forward — where neither it nor its tip moved while the merge was checked. */
const moveHere = async (git: Git, repo: string, m: { readonly label: string; readonly id: string; readonly into: string; readonly tip: string; readonly sha: string }): Promise<Result<string, string>> => {
  const now = await standing(git, repo);
  if (!now.ok || now.value.on !== m.into || now.value.at !== m.tip) return err(`${m.label} did not merge: ${m.into} moved while the merge was checked — /merge ${m.id} again`);
  const moved = await git(repo, ['merge', '--ff-only', m.sha]);
  return moved.ok ? ok('') : err(`${m.label} did not merge: ${m.into} could not move up to the merge — ${moved.error}`);
};

/** A merge git itself refused in a fresh trial of the tip: the same two tips refuse it again (`land-fix.ts`). */
export const ABORTED = 'the merge failed and was aborted';

/** Where the branch stood before a rebase landed `sha`, its last commit: nothing in the commits says which of them the
 *  landing brought, and an undo takes back them all (`results.ts brought`). */
export const landedFrom = (sha: string): string => `refs/briefy/landed-from/${sha}`;

export type Brought = { readonly commits: readonly string[]; /** What it landed on. */ readonly onto: string; readonly how: string };
/** What an undo reverts, newest first, and how it says so: a merge commit, a squash's one commit, or every commit a rebase
 *  landed (`landedFrom`), past any that changed nothing. A rebase with no record of where it began has its
 *  last commit reverted, and that is said. */
export const brought = async (repo: string, row: { readonly base?: string | null; readonly branch: string }, landed: string, parents: readonly string[]): Promise<Brought> => {
  const one = { commits: [landed], onto: `${landed}^1`, how: 'a revert commit' };
  if (parents.length > 1) return one;
  const from = await daemonGit(repo, ['rev-parse', '--verify', '--quiet', landedFrom(landed)]);
  const listed = from.ok ? await daemonGit(repo, ['rev-list', `${from.value.trim()}..${landed}`, '--', ':/']) : from;
  const all = listed.ok ? listed.value.split('\n').filter((sha) => sha !== '') : [];
  if (all.length > 0) return { commits: all, onto: from.ok ? from.value.trim() : one.onto, how: all.length === 1 ? one.how : plural(all.length, 'revert commit') };
  // The branch of work a rebase landed ends on the commit that landed; a squash's never does.
  const unknown = !listed.ok && parents[0] !== row.base && (await tipOf(repo, row.branch)) === landed;
  return unknown ? { ...one, how: `a revert commit of ${shortHash(landed)} alone, the last commit its rebase landed: Briefy has no record of where that landing began, so any earlier commit of it is still in` } : one;
};

/** The merge in your checkout: landed in a trial of its tip (`merge-way.ts`), held to the gate there, and only then
 *  your branch moved up to it. A merge that fails is the trial's to throw away: your checkout was never touched. */
const landHere = async (gits: Gits, repo: string, row: Landable & { readonly id: string; readonly brief?: string }, how: { readonly message: string; readonly way: MergeWay; readonly still: Still; readonly queue: string | null; readonly onRed?: OnRed | undefined }): Promise<Result<Placed, string>> => {
  const here = await standing(gits.repo, repo);
  if (!here.ok) return err(`${row.label} did not merge — your checkout's branch could not be read: ${here.error.trim()}`);
  const { on: into, at: tip } = here.value;
  const trial = await checkoutAt(gits.repo, repo, tip, { base: tip, own: row.worktree });
  if (!trial.ok) return err(`${row.label} did not merge — no trial of the merge could be cut: ${trial.error}`);
  try {
    // The trial's commit runs the repo's own hooks: its evidence check reads the brief this merge carries, there.
    const gitdir = await gits.repo(trial.value.dir, ['rev-parse', '--absolute-git-dir']);
    const briefed = gitdir.ok ? await tryCatch(() => writeTaskBriefAt(gitdir.value.trim(), row.brief)) : err(new Error(gitdir.error));
    if (!briefed.ok) return err(`${row.label} did not merge — the trial could not be given its brief: ${briefed.error.message}`);
    // **A replay lands the branch as it stands then** (`merge-way.ts replay`), and leaves the branch at the merge's own
    // commit, which the last read takes as the work it checked: so the tip is asked before anything is replayed — work
    // resumed meanwhile, or still running, is refused here and never replayed into the merge (front-door E4, D30).
    const replays = how.way === 'rebase';
    const held = replays ? await how.still() : null;
    if (held !== null) return err(`${row.label} did not merge: ${held}; nothing landed`);
    const merged = await landWork(gits, trial.value.dir, row, how);
    // **Named**, like every other refusal on the way here (row 7): the one sentence that has to stand alone in a corner
    // with no `❯ /merge 2` above it.
    if (!merged.ok) return err(`${row.label} did not merge — ${ABORTED}: ${merged.error}`);
    const made = await gits.repo(trial.value.dir, ['rev-parse', 'HEAD']);
    if (!made.ok) return made;
    const sha = made.value.trim();
    const left = { keep: merged.value.keep, made: sha, tip, was: merged.value.theirs, branch: row.branch, replayed: replays, holder: row.worktree, checkout: gits.checkout };
    if (await leftAsWas((args) => gits.repo(trial.value.dir, args), left)) return ok({ ...merged.value, files: [], sha: '', line: '', gated: undefined, nothing: true });
    const move = async (): Promise<Result<string, string>> => {
      // Before the branch moves, so no landing stands without it. Where it fails the undo says what it could not take back.
      if (replays) await gits.repo(repo, ['update-ref', landedFrom(sha), tip]);
      return how.queue === null ? moveHere(gits.repo, repo, { label: row.label, id: row.id, into, tip, sha }) : toQueue(gits.repo, repo, { label: row.label, ref: how.queue, sha, still: () => how.still(sha) });
    };
    const line = await gated(gits.repo, repo, { id: row.id, label: row.label, into, tip, sha, still: how.still, queued: how.queue !== null, own: row.worktree, onRed: how.onRed, move });
    return mapOk(line, (l) => ({ ...merged.value, sha, line: l.line, gated: l.gated }));
  } finally {
    await trial.value.drop();
  }
};

/** What only your checkout can do, said before anything is written: the tip `into` stands on, or the way there. */
const refusal = async (git: Git, repo: string, l: Landing): Promise<Result<string, string>> => {
  const back = `\`git switch ${l.into}\`, then /merge ${l.id}`;
  if (l.way === 'rebase') return err(`${l.label} did not merge into ${l.into}: a rebase replays work onto your checkout's own branch — ${back}`);
  const tip = await git(repo, ['rev-parse', `refs/heads/${l.into}`]);
  if (!tip.ok) return tip;
  const gate = await git(repo, ['diff', '--name-only', `${tip.value.trim()}...${l.branch}`, '--', DECLARATION]);
  if (!gate.ok || gate.value.trim() !== '') return err(`${l.label} did not merge into ${l.into}: ${l.branch} changes ${DECLARATION}, the team's gate — ${back}, where that change is weighed`);
  return ok(tip.value.trim());
};

/** The merge as a commit nothing points at yet: its tree, and dev — and for a merge the branch too — as its parents. */
const commitOf = async (git: Git, repo: string, l: Landing, tip: string): Promise<Result<string, string>> => {
  const tree = await git(repo, ['merge-tree', '--write-tree', l.into, l.branch]);
  if (!tree.ok) return err(`${l.label} did not merge into ${l.into}: ${l.branch} does not merge cleanly — \`git switch ${l.into}\`, then /merge ${l.id} to settle it there`);
  const identity = await ensureCommitIdentity(repo);
  if (!identity.ok) return err(identity.error.message);
  const parents = l.way === 'merge' ? ['-p', tip, '-p', l.branch] : ['-p', tip];
  return mapOk(await git(repo, ['commit-tree', tree.value.trim().split('\n')[0] ?? '', ...parents, '-m', l.message]), (value) => value.trim());
};

/** The merge, landed on `into` past your checkout — checked, then moved — with the paths it changed and the gate's line. */
export const landElsewhere = async (git: Git, repo: string, l: Landing): Promise<Result<Placed, string>> => {
  const tip = await refusal(git, repo, l);
  if (!tip.ok) return tip;
  // The repo's own commit-msg hook, which `commit-tree` never runs: a landing past it is a `--no-verify` by another road.
  const said = await worded(git, repo, { message: l.message, from: tip.value, branch: l.branch });
  if (!said.ok) return err(`${l.label} did not merge into ${l.into}: ${said.error.said}`);
  const sha = await commitOf(git, repo, { ...l, message: said.value.message }, tip.value);
  if (!sha.ok) return sha;
  // The developer's own contract, as dev holds it; dev moves by compare-and-swap.
  const move = async (): Promise<Result<string, string>> => {
    if (typeof l.queue === 'string') return toQueue(git, repo, { label: l.label, ref: l.queue, sha: sha.value, still: () => l.still(sha.value) });
    const moved = await git(repo, ['update-ref', `refs/heads/${l.into}`, sha.value, tip.value]);
    return moved.ok ? ok('') : err(`${l.label} did not merge: ${l.into} moved while the merge was checked — /merge ${l.id} again`);
  };
  const line = await gated(git, repo, { id: l.id, label: l.label, into: l.into, tip: tip.value, sha: sha.value, still: l.still, queued: typeof l.queue === 'string', own: l.own, onRed: l.onRed, move });
  if (!line.ok) return line;
  const files = await git(repo, ['diff', '--name-only', '-z', tip.value, sha.value]);
  return ok({ sha: sha.value, files: files.ok ? namesOf(files.value) : [], line: line.value.line, gated: line.value.gated, moved: null, keep: 'land', theirs: '', dropped: said.value.dropped, why: said.value.why });
};

/** **Where and how this merge lands** (task row 93): on your checkout's branch as it always did, or on your setting's
 *  branch past it — the way it lands (`wayFor`) the team's word, then yours, then the unit's own. */
export const landWhere = async (o: { readonly gits: Gits; readonly repo: string; readonly into: string | null; readonly message: string; readonly still: Still; readonly queue?: string | null; readonly onRed?: OnRed }, row: Landable & { readonly id: string; readonly brief?: string }): Promise<Result<Landed2, string>> => {
  const way = await wayFor(o.repo, row);
  const queue = o.queue ?? null;
  // Briefy's co-author line where the credit allows it (`credit.ts`), after what a squash keeps of the commits it folds;
  // a hook that refuses the message lands the merge in short.
  const credit = await creditOf(o.repo);
  const carried = way === 'squash' ? await carriedTrailers(o.gits.repo, o.repo, `${o.into ?? 'HEAD'}..${row.branch}`) : ok<readonly string[]>([]);
  if (!carried.ok) return err(`${row.label} did not merge: its commits could not be read for the co-authors a squash keeps — ${carried.error.trim()}`);
  const message = secretsHidden(withCredit(withTrailers(o.message, carried.value), credit));
  const landed = o.into === null ? await landHere(o.gits, o.repo, row, { message, way, still: o.still, queue, onRed: o.onRed }) : await landElsewhere(o.gits.repo, o.repo, { branch: row.branch, id: row.id, label: row.label, into: o.into, way, message, still: o.still, queue, own: row.worktree, onRed: o.onRed, brief: row.brief ?? null });
  return landed.ok ? ok({ ...landed.value, line: [landed.value.line, row.unread ?? ''].filter((part) => part !== '').join(' · '), omitted: uncredited(credit) }) : landed;
};

/** What a landing of `range` keeps of its commits: their task trace and every co-author, once each (`carriedOf`). */
export const carriedTrailers = async (git: Git, repo: string, range: string): Promise<Result<readonly string[], string>> => {
  return mapOk(await git(repo, ['log', '--format=%(trailers:only,unfold)', range]), carriedOf);
};
