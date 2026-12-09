// **What you changed after it landed** (the owner's plan, 2026-10-14, step 5 S5 — "gets better", and the plan's one
// number). The surest word on what a task got wrong is the owner's own next commit to the files it landed: a review is a
// model's opinion, a `/tell` is said mid-task, but an edit after the merge is the correction itself. Every ten minutes,
// for each task merged in the last week, the commits on the branch it landed on that touch its files are read; one that
// is the owner's own is said once as `task.edited`. `learned.ts` offers it as a standing line on the owner's `y`, and the
// week's numbers say how many merges were left untouched.
//
// **Briefy's own commits are not the owner's corrections** (S204). After the g33/g34 merges this said days-old tasks were
// corrected by "Land task #616 on goal/…" and by a goal worker's "docs: progress check reds alone", and the loop offered
// that docs subject as a standing line. How a commit is told apart is the reading's (`edits-read.ts`). The proposals
// already made from such commits, and not answered, are withdrawn once.
//
// **Off the loop** (scale step 1, design §4.1). The git logs and the walk run on the jobs thread (`jobs.ts`); here the
// loop only reads the landings from the store, says each edit once and keeps the marks. A look goes on from where the
// last one stopped, and reads at most `WHOLE_READS` landings whole: the first look after a restart reads the rest on the
// next looks, never a week of history at once.
import type { EventBus, Stamped } from '../core/events.js';
import { log } from '../core/log.js';
import { ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import { BRIEFY_COAUTHOR, BRIEFY_LEGACY_COAUTHOR } from '../workers/coauthor.js';
import { declaredIdentity } from './checks.js';
import { readEdits, sweepEdits, type Commit, type EditsAsk, type EditsRead, type Git, type Landed, type SweepAsk, type SweepRead } from './edits-read.js';
import { editsOff, sweepOff } from './jobs.js';
import { withdrawProposals } from './learned.js';
import { everyLook, type Away, type Looks } from './looks.js';

const EVERY_MS = 600_000;
/** How long after its merge an edit still says something about the task: a week, as the digest's numbers read. */
const EDIT_WINDOW_MS = 604_800_000;
/** A cap on the merges and edits read back, not a window. */
const READ = 2000;
/** The landings one look reads whole, from the landing — where no mark says where its last look stopped: the owner's
 *  week was 91 (2026-10-22), read whole in 3 s on the thread; a week of thousands waits for the looks after. */
const WHOLE_READS = 50;

type Edited = Extract<Stamped, { type: 'task.edited' }>;

/** The tasks merged since `since`, each with the commit it landed as, the branch and its files. */
const landedIn = (store: Pick<Store, 'recent'>, repo: string, since: number): readonly Landed[] => {
  const rows = store.recent(['task.merged'], READ, repo, { at: since });
  return (rows.ok ? rows.value : []).flatMap((e) => (e.type === 'task.merged' && (e.sha ?? '') !== '' && (e.into ?? '') !== '' && e.files.length > 0 ? [{ taskId: e.taskId, sha: e.sha ?? '', into: e.into ?? '', files: e.files }] : []));
};

/** Briefy's co-author lines in this repo: its own, its own before the App's address, and the one the repo's `identity`
 *  names (`checks.ts declaredIdentity`). */
const coauthorsIn = async (cwd: string): Promise<readonly string[]> => {
  const { coauthor } = await declaredIdentity(cwd);
  const own = [BRIEFY_COAUTHOR, BRIEFY_LEGACY_COAUTHOR];
  return coauthor.ok && !own.includes(coauthor.value) ? [...own, coauthor.value] : own;
};

/** The edits said before this process, every one since the store began: the ones before S204 included. */
const editedIn = (store: Pick<Store, 'recent'>, repo: string): readonly Edited[] => {
  const rows = store.recent(['task.edited'], READ, repo, { at: 0 });
  return (rows.ok ? rows.value : []).flatMap((e) => (e.type === 'task.edited' ? [e] : []));
};

type Watch = { readonly cwd: string; readonly store: Store; readonly bus: EventBus; readonly repo: string; readonly everyMs?: number; readonly git?: Git };

/** Where a look is read: on the jobs thread — or, given a git of its own as a test gives one, here on that git. */
type Readers = { readonly look: (ask: EditsAsk) => Promise<Result<EditsRead, string>>; readonly sweep: (ask: SweepAsk) => Promise<Result<SweepRead, string>> };
const readersOf = (run: Git | undefined): Readers =>
  run === undefined ? { look: editsOff, sweep: sweepOff } : { look: async (ask) => ok(await readEdits(ask, run)), sweep: async (ask) => ok(await sweepEdits(ask, run)) };

/** The edits said before that were not the owner's, read again under this rule, and the unanswered proposals made from
 *  them withdrawn (`learned.ts withdrawProposals`). A one-time sweep, so it reads each landing whole. */
const withdrawBriefys = async (d: Watch, said: readonly Edited[], o: { readonly coauthors: readonly string[]; readonly read: Readers }): Promise<void> => {
  const tasks = new Set(said.map((e) => e.taskId));
  const landings = landedIn(d.store, d.repo, 0).filter((m) => tasks.has(m.taskId));
  if (landings.length === 0) return;
  const read = await o.read.sweep({ cwd: d.cwd, coauthors: o.coauthors, landings });
  if (!read.ok) {
    log(`edited-after: Briefy's own commits were not read again (${read.error}); the next start reads them`);
    return;
  }
  const notOwners = landings.flatMap((l, i) => {
    const others = new Set(read.value.others[i]?.shas ?? []);
    return said.filter((e) => e.taskId === l.taskId && others.has(e.sha));
  });
  withdrawProposals(d, notOwners);
};

/** Each of the owner's edits to a landing said once. */
const sayOnce = (d: Watch, said: Set<string>, l: Landed, owners: readonly Commit[]): void => {
  for (const c of owners) {
    const key = `${l.taskId}:${c.sha}`;
    if (said.has(key)) continue;
    said.add(key);
    d.bus.emit({ type: 'task.edited', taskId: l.taskId, sha: c.sha, files: [...l.files], subject: c.subject });
  }
};

/** The watch: each landed task's later commits read, each edit said once (seeded from what was said before a restart),
 *  and, on its first look, what was said of Briefy's commits before S204 taken back. A look goes on from where the last
 *  one that read a landing in full stopped (its branch's tip then), so it costs what changed on the branch, never the
 *  whole history since the landing: an unmoved branch costs one `rev-parse`. The mark moves only once both logs were read
 *  and every edit in them said; a look that fails leaves it, and the next reads the same commits again. */
export const watchEdits = (d: Watch): Looks => {
  const read = readersOf(d.git);
  const before = editedIn(d.store, d.repo);
  const said = new Set(before.map((e) => `${e.taskId}:${e.sha}`));
  const marks = new Map<string, string>();
  let swept = false;
  const look = async (away: Away): Promise<void> => {
    const coauthors = await away(coauthorsIn(d.cwd));
    if (!swept) await withdrawBriefys(d, before, { coauthors, read: { look: read.look, sweep: (ask) => away(read.sweep(ask)) } });
    swept = true;
    const landings = landedIn(d.store, d.repo, Date.now() - EDIT_WINDOW_MS);
    const markOf = (l: Landed): { readonly mark?: string } => {
      const mark = marks.get(`${l.taskId}:${l.sha}`);
      return mark === undefined ? {} : { mark };
    };
    const asked = await away(read.look({ cwd: d.cwd, coauthors, landings: landings.map((l) => ({ ...l, ...markOf(l) })), cap: WHOLE_READS }));
    if (!asked.ok) {
      log(`edited-after: a look was not read (${asked.error}); the next one reads the same commits`);
      return;
    }
    for (const line of asked.value.said) log(line);
    for (const [i, l] of landings.entries()) {
      const got = asked.value.landings[i];
      sayOnce(d, said, l, got?.owners ?? []);
      if (got !== undefined && got.tip !== null) marks.set(`${l.taskId}:${l.sha}`, got.tip);
    }
  };
  return everyLook(look, d.everyMs ?? EVERY_MS, 'edited-after');
};
