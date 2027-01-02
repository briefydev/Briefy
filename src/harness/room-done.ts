// A room's `/done`: the repo's own checks passed and another model read the change. What the room left uncommitted is committed
// where its HEAD is and its branch moved there; the checks run inside the room's own jail; the review is the one every task
// gets (`review.ts`); and the ready card puts what the CLI claimed beside what was verified. Nothing is taken unless you take it.
import { CHECK_MARK, checkStatus } from '../core/check-mark.js';
import type { CompletionRef } from '../core/completion.js';
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js'; import { claimAt } from '../core/hunks.js';
import type { Store, TaskRow } from '../memory/store.js';
import { commitsSeparate } from '../memory/task-filing.js';
import type { Origin } from '../memory/work-origin.js'; import type { Asked } from '../core/cut-off.js';
import type { RoomOpen } from './rooms-api.js';
import { reachingAs } from '../workers/check-door.js';
import { daemonGit } from '../workers/daemon-git.js';
import { awayOf, followedOr } from '../workers/head.js';
import { keepRulesOut } from '../workers/rules-files.js';
import { ownPaths, uncommittedWork } from '../workers/worktree.js';
import type { Leased } from '../workers/pool.js';
import { readTurns, turnChanged } from './room-ledger.js';
import { cutToHeadline, leftToYou, type Finding, type Report } from '../workers/report.js';
import { changedIn, type Changed } from '../core/changes.js';
import { lineOf } from './landing.js';
import { hookWidth, shortened } from '../core/phrase.js';
import { SUBJECT_MAX } from '../workers/subject-style.js';
import { declaredIdentity, taskDiffBase } from './checks.js';
import { creditedWhereTaken } from './credit.js';
import type { Asker } from './ask.js';
import { prTask } from './pr-open.js';
import { git as inRepo, mergeTask } from './results.js';
import { roundClosed, takesItself } from './room-study.js'; import { blockingIn } from './severity.js';
import { couldNotRead } from './reviewed.js';
import { verifyWorktree, type Check } from './verify.js';
import { plural, unmarked } from '../core/words.js'; import { REVIEW } from '../core/budgets.js';
import { shortOfIdentity } from '../providers/models.js';
import { landsWord } from './lands-on.js';
import { remotesOf } from '../workers/repo-origin.js';
import { beforeCompletion, completionRevision, recordCompletion } from './task-completion.js';
import { moveTask, rowSaved } from './task-row.js';
import { saveDraft } from './kept-saved.js';

/** Past this many changed lines the card says the change is large: it is read less well, by any reviewer. */
const LARGE_LINES = 400;
/** How many blockers the card names in full; the rest are counted and `/review <task>` reads them all. */
const NAMED_BLOCKERS = 3;
const LINE_CHARS = 100;

/** What `/done` found: whether the checks passed and each one, the report the room was held to, what it changed. */
/** `own`: what the checks the room's own `.briefy.json` added said, apart from `checks` (`verify.ts Verification.own`). */
export type Checked = { readonly completion?: CompletionRef; readonly passed: boolean; readonly checks: readonly Check[]; readonly own?: readonly Check[]; readonly report: Report; readonly changed: readonly Changed[] };

/** A finding as the review's event carries it. */ type Found = Pick<Finding, 'path' | 'line' | 'claim'> & { readonly severity: string };

/** What another model found, with the verdict's own counts (`findings` may show fewer), or why nobody read it: `wanted`, a review wanted that did not come whole. */
export type Read = { readonly by: string; readonly findings: readonly Found[]; readonly blocking: number; readonly found?: number | undefined; readonly unread?: string | undefined } | { readonly none: string; readonly wanted: boolean };
/** What is known to block: a whole count, or not known and why — never 0 for not known. */ export type Known = { readonly count: number } | { readonly unknown: string };
/** The ready card's word for it, and what it says when it takes the work by itself. */ const knownSaid = (k: Known): string => ('unknown' in k ? `not known to be clean: ${k.unknown}` : k.count === 0 ? 'nothing blocks' : `${String(k.count)} blocking`);
const takenSaid = (r: Read, lines: number): string => `${'none' in r ? `checks passed · review: none — ${r.none} · small` : 'clean and small'} (${String(lines)} lines) — taking it by itself, as you granted`;
export const knownBlocking = (r: Read): Known => ('none' in r ? (r.wanted ? { unknown: r.none } : { count: 0 }) : r.unread === undefined ? { count: r.blocking } : { unknown: couldNotRead(r.unread) });
/** How many the review noted, said as a floor where the count is not on its event. */ const notedSaid = (r: Extract<Read, { readonly by: string }>): string => r.found === undefined && r.findings.length >= REVIEW.findingsShown ? `${String(r.findings.length)} or more` : String(r.found ?? r.findings.length);

/** The card's three answers: the work into the branch it lands on, out as a pull request, or back to the room. */
export const TAKE = 'take it';
const PUBLISH = 'open a PR';
export const BACK = 'back to the agent';

/** git in a room's checkout, by the daemon's own hand, its failure in words. */
const git = async (cwd: string, args: readonly string[]): Promise<Result<string, string>> => {
  const r = await daemonGit(cwd, args);
  return r.ok ? ok(r.value) : err(r.error.message);
};

/** A row on the board for work a room does or waits on, said to the bus as any task's is: its id. `of`: the work it
 *  carries on, whose separate commits stay asked for. `opened`: by whom, the person or a phone. */
export const fileRoomTask = (d: { readonly store: Pick<Store, 'addTaskFrom' | 'updateTask' | 'transaction' | 'events' | 'task' | 'goalTasks'>; readonly bus: Pick<EventBus, 'forRepo'>; readonly repo: string }, brief: string, of?: Pick<TaskRow, 'id'>, opened?: Pick<RoomOpen, 'asPerson' | 'byPhone' | 'off'>): Result<string, string> => {
  const off = opened?.off?.() ?? null, origin: Origin = { kind: 'room', ref: '' }; if (off !== null) return err(off);
  const filed = d.store.transaction(() => {
    const added = d.store.addTaskFrom((opened?.byPhone ?? opened?.asPerson)?.(origin) ?? origin, brief, 'implement');
    if (!added.ok) return added;
    const stamped = d.store.updateTask(added.value, { repo: d.repo });
    return stamped.ok ? added : stamped;
  });
  if (!filed.ok) return err(filed.error.message);
  const asked = of === undefined ? { separate: false } : commitsSeparate(d.store, of.id), bus = d.bus.forRepo(d.repo);
  bus.emit({ type: 'task.created', taskId: filed.value, brief, compiled: null, ...(asked.separate ? { commits: 'separate' as const } : {}) });
  if (asked.unread !== undefined) bus.emit({ type: 'task.alert', taskId: filed.value, kind: 'room', detail: asked.unread });
  return filed;
};

const oneLine = (text: string): string => lineOf(text, LINE_CHARS);
/** What the room left, as a commit says it: your first words, shortened (`core/phrase.ts`), the whole line under it where cut. */
const leftMessage = (brief: string): string => {
  const line = brief.replace(/\s+/gu, ' ').trim();
  const subject = shortened(line, SUBJECT_MAX, hookWidth);
  return subject === line ? subject : `${subject}\n\n${line}`;
};

/** What the room left uncommitted, committed where its HEAD is — your first words, and a worker's trailers. Its work
 *  and nothing of Briefy's: Briefy's rules in a repo's own tracked AGENTS.md stay out of the branch,
 *  while an edit the agent made to the repo's text there lands. What it gives back is why Briefy's co-author line was
 *  left out of that commit, for the caller to say once; '' where it was not. */
const commitLeft = async (l: Leased, row: Pick<TaskRow, 'id' | 'brief'>, store: Pick<Store, 'byKind'>): Promise<Result<string, string>> => {
  const at = l.worktree.path;
  const work = await uncommittedWork(at);
  if (!work.ok) return err(work.error.message);
  if (work.value === '') return ok('');
  // Everything, then Briefy's own files back out — a path that is absent or ignored is no error to `reset` — then the
  // repo's part of a rules file it tracks staged again, which that reset took back to HEAD with the rest.
  const added = await git(at, ['add', '-A']);
  const out = added.ok ? await git(at, ['reset', '-q', '--', ...(await ownPaths(at))]) : added;
  if (!out.ok) return err(added.ok ? `Briefy's own files could not be taken back out, so nothing is committed and everything is staged (${out.error}) — /done again commits without them` : out.error);
  await keepRulesOut(at);
  // Briefy's line only where the repo asked for its lines (task row 107): a room is your own CLI's work. Its co-author
  // line only where the credit allows it (`credit.ts`), and the repo's commit-msg hook takes it — asked in the repo, by a
  // git that runs it: a refusal drops it.
  const lined = (await declaredIdentity(at)).attribution !== 'none';
  const said = await creditedWhereTaken({ git: inRepo, store, repo: l.worktree.repo, at }, `${leftMessage(row.brief)}${lined ? `\n\nBriefy-Task: ${row.id}` : ''}`);
  const committed = await git(at, ['commit', '-m', said.message]);
  return committed.ok ? ok(said.omitted) : committed;
};

/** The report a room is held to: what its CLI said it did, and every path its branch changed. Its summary is a
 *  headline as a worker's is: a story is cut to its first sentence, the whole kept in `notes` — never sent back, as a
 *  worker's is once, for the room is yours and `/done` is your word that it is done. */
const reportOf = (claimed: string, changed: readonly Changed[]): Report => cutToHeadline({
  kind: 'report',
  summary: claimed === '' ? 'the agent said nothing of what it did' : claimed,
  changes: changed.map((c) => ({ path: c.file, kind: 'modified', note: '' })),
  decisions: [],
  needs_answer: [],
  open_questions: [],
  lessons: [],
  confidence: null,
  done_when: [],
  findings: [],
});

const currentRoom = async (l: Leased, completion: CompletionRef | undefined): Promise<Result<CompletionRef, string>> => {
  if (completion === undefined) return err('completion revision no longer matches its evidence');
  const revision = await completionRevision(l.worktree.path);
  if (!revision.ok || revision.value.head !== completion.head || revision.value.tree !== completion.tree) return err('completion revision no longer matches its evidence');
  return ok(completion);
};

/** Commit what is left, move the branch, and run the repo's checks on it in the room's own jail. What the CLI claimed
 *  is read once the work is committed: a turn's end shows on its title before its last hook says what it did. */
const checkRoom = async (o: Pick<DoneDeps, 'store' | 'say'>, l: Leased, row: TaskRow, claimed: () => string): Promise<Result<Checked, string>> => {
  // What is checked is what lands: the branch's own commits, never those of other work the checkout is on.
  const away = await awayOf(l.worktree);
  if (away !== null) return err(`nothing checked: the agent is ${away} — then /done`);
  const left = await commitLeft(l, row, o.store);
  if (!left.ok) return err(`what the CLI left could not be committed: ${left.error}`);
  if (left.value !== '') o.say(row.id, `committed what the CLI left ${left.value}`);
  const followed = await followedOr(l.worktree, '');
  if (!followed.ok) return err(`nothing checked: ${followed.error}`);
  const at = await taskDiffBase(l, row);
  if (!at.ok) return at;
  const base = at.value, changed = await changedIn(git, l.worktree.path, `${base}..HEAD`);
  if (!changed.ok) return changed;
  if (changed.value.length === 0) return err(`#${row.id} has changed nothing yet — nothing to check`);
  const report = reportOf(await workSaid(l.worktree, claimed()), changed.value);
  return verifyRoom(o.store, l, row, { base, changed: changed.value, report });
};

/** **What the work does, in its CLI's words** (walk 7): the reply of the newest turn that changed a file, not the last
 *  reply — a question asked after the work ("where did my changelog go?") made the card's `claimed:` its answer. No
 *  turn that changed a file said anything (no ledger, a CLI whose hooks carry no reply): the last reply, as before. */
const workSaid = async (room: Pick<Leased['worktree'], 'path' | 'branch' | 'repo'>, last: string): Promise<string> => {
  const turns = (await readTurns(room)) ?? [];
  for (const t of [...turns].reverse()) if (t.undone === null && t.said !== '' && (await turnChanged(room, t))) return t.said;
  return last;
};

const verifyRoom = async (store: Store, l: Leased, row: TaskRow, work: { readonly base: string; readonly changed: readonly Changed[]; readonly report: Report }): Promise<Result<Checked, string>> => {
  const { base, report, changed } = work;
  const before = await beforeCompletion(store, row.id, l.worktree.path);
  if (!before.ok) return before;
  if (before.value.row.workerId !== l.worker.id) return err('the room no longer owns this task');
  const v = await reachingAs(l.worktree.repo, row.id, () => verifyWorktree({ cwd: l.worktree.path, branch: l.worktree.branch, repo: l.worktree.repo, base, mode: 'implement', report, sentBack: () => true, jail: l.jail }));
  if (!v.passed) return ok({ passed: false, checks: v.checks, ...(v.own === undefined ? {} : { own: v.own }), report, changed });
  const completion = await recordCompletion({ store, cwd: l.worktree.path, at: before.value }, report, v);
  return completion.ok ? ok({ passed: true, checks: v.checks, ...(v.own === undefined ? {} : { own: v.own }), report, changed, completion: completion.value }) : completion;
};

/** A check as the card says it: its mark, its name, and why where it is no plain pass. */
const checkLine = (c: Check): string => `${CHECK_MARK[checkStatus(c)]} ${c.name}${checkStatus(c) === 'ok' ? '' : ` — ${oneLine(c.evidence)}`}`;

/** The review, as the card says it: what blocks first, each with where it is. */
const readLines = (r: Read): readonly string[] => {
  if ('none' in r) return [`review: none — ${r.none}`];
  const unread = r.unread === undefined ? [] : [couldNotRead(r.unread)];
  if (r.blocking === 0) return unread.length > 0 ? unread : [`review by ${shortOfIdentity(r.by)}: nothing blocks (${notedSaid(r)} noted)`];
  const named = blockingIn(r.findings).slice(0, NAMED_BLOCKERS).map((f) => `  ✗ ${claimAt({ ...f, claim: oneLine(f.claim) })}`);
  const more = r.blocking > named.length ? [`  …and ${String(r.blocking - named.length)} more — /review <task> reads them all`] : [];
  return [...unread, `review by ${shortOfIdentity(r.by)}: ${String(r.blocking)} blocking`, ...named, ...more];
};

/** The ready card: what the room's CLI claimed, beside what was verified. */
const readyText = (row: Pick<TaskRow, 'id' | 'brief' | 'branch' | 'landsOn'>, c: Checked, r: Read): string => {
  const added = c.changed.reduce((n, f) => n + f.added, 0);
  const removed = c.changed.reduce((n, f) => n + f.removed, 0);
  const size = `size: +${String(added)} −${String(removed)} in ${plural(c.changed.length, 'file')}${added + removed > LARGE_LINES ? ` — past ${String(LARGE_LINES)} lines, a large change is read less well` : ''}`;
  // Where it goes, named before anything is taken (task row 123): its branch, and the branch it lands on.
  return [`#${row.id} is ready — ${oneLine(row.brief)}`, `lands: ${row.branch ?? ''} → ${landsWord(row.landsOn)}`, `claimed: ${oneLine(unmarked(c.report.summary))}`, `checked: ${c.checks.map(checkLine).join(' · ')}`, ...readLines(r), size].join('\n');
};

/** What `/done` and its card reach: the store and the bus, the card, the repo your branch is in, and the room's own
 *  row line. */
export type DoneDeps = { readonly store: Store; readonly bus: EventBus; readonly asker: Asker; readonly repo: string; readonly say: (taskId: string, line: string) => void };

/** `/done`: checked, and — passed — the room's work is done like any task's: its row says so, and the review loop
 *  every task goes through reads it on a model that did not write it, or says why it does not (the dial off, a
 *  change sized trivial, which nothing reads). What lands is the room's to card (`rooms.ts`). */
export const roomDone = async (d: DoneDeps, l: Leased, row: TaskRow, o: { readonly claimed: () => string; readonly passed: (c: Checked) => void }): Promise<Result<Checked, string>> => {
  d.say(row.id, 'checking the work…');
  const c = await checkRoom(d, l, row, o.claimed);
  if (!c.ok) {
    d.say(row.id, c.error);
    return c;
  }
  if (!c.value.passed) {
    const failed = c.value.checks.filter((k) => !k.ok);
    d.say(row.id, `checks failed: ${failed.map((k) => k.name).join(' · ')} — fix it in the CLI, then /done`);
    return err(failed.map(checkLine).join('\n'));
  }
  const completion = await currentRoom(l, c.value.completion);
  if (!completion.ok) return completion;
  // **What its checks kept, into your project's Exports/Drafts at once** (`kept-saved.ts`), before the done says so.
  await saveDraft(d, l.worktree.repo, { taskId: row.id, head: completion.value.head, v: c.value });
  const summary = c.value.report.summary;
  // Held before the news: a review loop with its dial off answers inside `task.done` itself.
  const saved = moveTask(d, { id: row.id, expectedState: row.state, publish: (event) => { o.passed(c.value); d.bus.inject(event); } }, { state: 'done', fromStates: ['queued', 'running', 'verifying', 'done'], summary, report: JSON.stringify(c.value.report), lastAction: 'checks passed · another model reads it' }, { type: 'task.done', summary, confidence: c.value.report.confidence, workerId: l.worker.id, kept: { facts: 0, decisions: 0 }, branch: row.branch ?? '', firstDone: false, reviewOf: row.reviewOf, ...leftToYou(c.value.report), completion: completion.value, repo: d.repo });
  if (!rowSaved(d.bus, row.id, saved)) return err(saved.error.message);
  return c;
};

/** The card, and what its answer does: the work taken into your branch — the room closes with it — out as a pull
 *  request, or left where it is, the room yours again. `v.off`: of who asked for `/done`; cut off, nothing is taken without the card. `close` lets the room go once its work has landed. */
export const roomReady = async (d: DoneDeps, row: TaskRow, v: { readonly checked: Checked; readonly read: Read } & Readonly<Asked>, close: () => Promise<void>): Promise<void> => {
  const { checked: c, read: r } = v, by: Asked = {}, known = knownBlocking(r), clean = 'count' in known && known.count === 0, lines = c.changed.reduce((n, f) => n + f.added + f.removed, 0);
  /** The round is recorded as its work lands; the offer it may earn waits on its own card, never holding the room. */
  const closed = (round: { readonly clean: boolean; readonly auto: boolean }): void => {
    void roundClosed(d, { taskId: row.id, lines, ...round });
  };
  const take = async (how: 'itself' | 'card'): Promise<void> => {
    const merged = await mergeTask({ store: d.store, bus: d.bus, asker: d.asker }, d.repo, row.id, { auto: how === 'itself', off: how === 'itself' ? v.off : by.off });
    d.say(row.id, merged.ok ? merged.value : merged.error);
    // **A take that did not land is news**: on this row alone, under a card that had said "taken into your branch", the
    // chat, the board and the user would all hear that the work landed. Said as every hold is.
    if (!merged.ok) d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'no-take', detail: `not taken — ${merged.error}` });
    closed({ clean: merged.ok && clean, auto: how === 'itself' });
    if (merged.ok) await close();
  };
  // Earned (`room-study.ts`): a small clean change is taken with nobody asked, and says so on its row.
  if (clean && takesItself({ ...d, off: v.off }, 0, lines)) {
    d.say(row.id, takenSaid(r, lines));
    await take('itself');
    return;
  }
  const origin = (await remotesOf(d.repo)).includes('origin');
  d.say(row.id, `ready — ${knownSaid(known)} · /merge ${row.id} lands it on ${landsWord(row.landsOn)}${origin ? `, /pr ${row.id} opens a PR` : ''}`);
  // What an answer makes true, said once it is taken — so never a merge or a push before it ran (task row 102): the card
  // said "taken into your branch" while the merge it started conflicted and was undone. Their ends are said after them.
  const answer = await d.asker.ask(readyText(row, c, r), [TAKE, ...(origin ? [PUBLISH] : []), BACK], { taskId: row.id, answeredOff: (off) => { by.off = off; }, outcomes: { [TAKE]: `taking it into ${landsWord(row.landsOn)} — said here once it lands`, [PUBLISH]: 'pushing it and opening a pull request — said here once it is up', [BACK]: 'the agent is yours again' } });
  if (answer === TAKE) {
    await take('card');
    return;
  }
  closed({ clean: false, auto: false });
  if (answer === PUBLISH) {
    const opened = await prTask({ store: d.store, bus: d.bus, asker: d.asker, off: by.off }, d.repo, row.id);
    d.say(row.id, opened.ok ? opened.value : opened.error);
    if (!opened.ok) d.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'no-take', detail: `not published — ${opened.error}` });
  }
};
