// The next move, offered (T19 row 2): every reply ends on one-key chips — `2 findings. Fix them? [y] · Diff [d]`
// — so the front offers and never only answers. Pure: the reply's words, the line that asked, and the board's
// rows in → the chips out. What a chip *runs* is a line the composer could have taken — `/merge #12` — so the key
// goes through the keymap and the line through the router like anything typed (R7): a chip is a shortcut to a line,
// never a second door.
//
// **A chip is about work, never a guess at an answer** (the live room, 2026-11-26). "Fix it?" used to stand under any
// answer that showed code — a fence, or a `path:line`. Once the chat was asked for exact paths and for commands in
// code blocks, that was most answers: "how do I run the tests?" was offered a fix. An answer that can be acted on
// says its own next step in its last line, in the model's words; nothing here reads an answer's words for one.
//
// The chips are the **latest** reply's and only its: an offer is made at the end of an answer, and once the
// conversation has moved on it is gone with the moment it was about. A chip names a task where the reply does
// — `#12` in its words — or the line before it did, or, where the answer could be about the work at all, the
// one selected; its state decides what is offered, read off the tree the sidebar draws from, so a chip never
// offers a merge the daemon would refuse — nor one under an answer that was never about a task (`inherits`).
import { correctionRest, route, unsureKindRest } from '../core/router.js';
import { asksForPr, resumeHold, resumeLift, stoppedByYou, whereSaid } from '../core/words.js';
import { typingRule } from './rule-draft.js';
import { standingLine } from '../memory/own-words.js';
import { LEGACY_WORK_FAILED_NOTICE, WORK_FAILED_NOTICE } from './screens/news-said.js';
import type { Keyed } from './state.js';
import type { TaskNode, Tree } from './tree.js';
import type { Guess } from './fix-guess.js';
import { reviewOut } from './screens/board-waits.js';
import { madeAsk, madeIn, type MadeHeld } from '../core/made.js';

export type Chip = {
  readonly key: string;
  readonly label: string;
  readonly line: string;
  /** The reply that offers it, by its line's `seq`: what Esc puts away (`ui.offerShut`). Unset off the latest reply. */
  readonly at?: number;
};

export type OfferInput = {
  /** The reply, whole. */
  readonly reply: string;
  /** The line that asked for it — yours, or the daemon's news. */
  readonly said: string;
  /** The board's rows, as the tree holds them: the state decides the chip. */
  readonly tasks: readonly { readonly taskId: string; readonly state: string; readonly paused: boolean; /** The branch it lands on (task row 123), '' or absent where not said. */ readonly landsOn?: string; /** The goal it belongs to, which lands it; '' or absent for a task of its own. */ readonly goal?: string; /** What its review counted (`board-row.ts rowReview`); absent where none read it. */ readonly review?: { readonly blocking: number; readonly other: number }; /** The fix task its review filed (`task.reviewed` `fixTaskId`): its findings are that task's now. */ readonly fixedBy?: string; /** The mode it was filed in ('' unknown): a plan or a review has nothing of its own to merge. */ readonly mode?: string; /** **Its take, as you are asked it**, where it made a file (`core/made.ts madeAsk`): `Your film is ready — … Keep it as final?`. */ readonly ask?: string; /** Its review is out now (`stage` `review`, as the sidebar reads it): what it finds is not in yet. */ readonly reviewing?: boolean; /** No plain resume carries it on (`words.ts resumeHold`). */ readonly held?: boolean; /** A stop you made (`words.ts stoppedByYou`): no resume is offered under it. */ readonly stopped?: boolean; /** **Its request asked for a pull request** (`asksForPr`): what `/pr` does then — `push` where origin is no GitHub. */ readonly pr?: 'pr' | 'push' }[];
  readonly selected: string | null;
  /** The reply is memory's answer (`state.ts memoryTurn`): its `#13` is a kept line's number, never a task's. */
  readonly memory?: boolean;
  /** The lines you said before `said` in this conversation, oldest first: what a repeated correction is read against. */
  readonly before?: readonly string[];
  /** The reply was read back when the room reopened (a restart, a folder switched back to), not heard live: the one
   *  reply a waiting take may stand under without naming it (`waitingTake`). */
  readonly reopened?: boolean;
};

const TASK_REF = /#(\d+)\b/u;
/** `3 must-fix issues`, `1 blocker`: work a review says is not ready — its merge is not the next move (the first run,
 *  2026-09-30: "Merge? [m]" under "the review found 3 must-fix, fix task #4 filed"). `no must-fix` is not this. */
const MUST_FIX = /\b[1-9]\d*\s+(?:must-fix|blockers?)\b/iu;
/** **The turns whose answer can be about the work**, so the row the sidebar has selected may stand in for a
 *  task the words never named. Every other kind the router settles on its own is an answer about something
 *  else, and the selection is not its address. */
const ABOUT_WORK: ReadonlySet<string> = new Set(['chat', 'event']);

/** Whether this exchange may fall back to the selection at all. The fallback is right for `how is it going` →
 *  `still going` — the reply is about the selected task and simply does not spell its number. It is wrong for
 *  everything the router already knows is not work, and all three of those drew `↳ Merge? [m] · Diff [d]` under
 *  an answer that had nothing to do with the task: `/models` and `/budget` are a **command's** own output, and a
 *  mashed line is **unknown** — the front refusing a line it cannot act on. A `memory` line records a
 *  preference and a `task` line files new work, so neither is about the row you had selected either.
 *
 *  The router is asked rather than second-guessed: what a line *is* has one owner (`core/router.ts`, R7), the
 *  same one the verifier asks of a task's brief. An empty `said` — a reply with nothing before it — routes to
 *  `chat`, which leaves a daemon's own news able to offer as it always has (the drive's row 11). */
const inherits = (said: string): boolean => ABOUT_WORK.has(route(said).kind);

/** The task a reply is about: named in the reply, else in the line that asked, else the one selected — and the
 *  last of those only where the answer could be about the work at all. Memory's answer names no task: `kept #13 for
 *  linkbox2: never change package.json` stood over `Diff d`, task #13's (the repeat walk, 2026-11-28). */
const taskOf = (i: OfferInput): string | null => (i.memory === true ? null : TASK_REF.exec(i.reply)?.[1] ?? TASK_REF.exec(i.said)?.[1] ?? (inherits(i.said) ? i.selected ?? (i.reopened === true ? waitingTake(i) : null) : null));

/** **The one take still waiting on you** (the walk, 2026-11-30): `Your film is ready — …. Keep it as final?` stood only
 *  under the reply that spelt `#6`; the chat's next answers said `/merge 6` and `/drop 6`, named no `#`, and the take was
 *  drawn nowhere — in a live window and in a fresh one alike, until it was answered. Where an answer about the work names
 *  no task and nothing is selected, the newest work whose made file waits for its keep (`ask`, done and yours to merge) is
 *  what it is about: the board's order is the order work was filed in, and the latest take is the one just offered.
 *  **Once, under the reply the room reopened on** (the owner, 2026-11-30: "show the offer only once"): the take then hung
 *  under every later answer. Heard live, the take stands under the reply that made it; only a restart, which lost that
 *  offer, puts it back — under the last reply read back, never under one that came after. */
const waitingTake = (i: OfferInput): string | null => i.tasks.findLast((t) => t.ask !== undefined && waitsOnMerge(t))?.taskId ?? null;

/** The chips a task's state earns: what can be done with it next, and nothing the daemon would refuse. The board
 *  beside the Briefy tab offers the same chips on the row it has lit (R7): one table of next moves. */
/** **Only work that changes something has a diff to read** (the repeat walk, 2026-11-28: `Diff d` under a finished plan).
 *  Finished work is read whole before it is merged (developer drive, 2026-12-10: `/diff` put it in a 46-column pane, cut
 *  with "…"): `/review` opens the full-screen review, every hunk with its findings, `m` merging from there. */
const diffOf = (id: string, row: OfferInput['tasks'][number]): readonly Chip[] => (NOTHING_TO_MERGE.has(row.mode ?? '') ? [] : [{ key: 'd', label: 'Diff', line: `${row.state === 'done' ? '/review' : '/diff'} ${id}` }]);
/** …never under a row no plain resume carries on (`words.ts resumeHold`): "Resume?" stood under "ordinary
 *  resume cannot replenish it" (the fourth walk, 2026-11-29). What carries that work on is your own words —
 *  `/resume 7 <what holds>`, or the work asked for again — which is no chip. Nor under a stop you made, which the news
 *  of it offers none after either (`words.ts stoppedByYou`). */
const resumeOf = (id: string, row: OfferInput['tasks'][number], diff: readonly Chip[]): readonly Chip[] =>
  row.held === true || row.stopped === true ? diff : [{ key: 'r', label: 'Resume?', line: resumeLift(id) }, ...diff];
/** **Work you asked to go out as a pull request offers that first** (the 17-job matrix, 2026-11-30: "add a --json flag and
 *  open a PR" finished on "Merge #1 into main?" alone, and the PR had to be asked for again in words). Where origin is no
 *  GitHub, `/pr` pushes the branch and opens none (`pr-open.ts pushOnly`), and the offer says that. */
const publishOf = (id: string, row: OfferInput['tasks'][number]): readonly Chip[] =>
  row.pr === undefined ? [] : [{ key: 'o', label: row.pr === 'push' ? `Push the branch of #${id} to origin?` : `Open the pull request for #${id}?`, line: `/pr ${id}` }];
/** What `/pr` does for a row whose request asked for one (`publishOf`), or nothing. **Nothing where that is a push origin
 *  already holds** (the third 17-job matrix, 2026-11-30: "Push the branch of #1 to origin?" stood under work whose head
 *  was on origin/json-flag already): the done line says where it is (`lands-on.ts sayPublished`). Nor once Briefy pushed
 *  it as the work finished (`pr-asked.ts`), the pull request opened with it where origin is GitHub. */
const prOf = (t: Partial<Pick<TaskNode, 'brief' | 'publishes' | 'pushed'>>): { readonly pr?: 'pr' | 'push' } => {
  const pr = t.publishes ?? 'pr';
  return asksForPr(t.brief ?? '') && t.pushed === undefined ? { pr } : {};
};
export const forTask = (id: string, row: OfferInput['tasks'][number]): readonly Chip[] => {
  // **A card open on the task is its next move, whatever its state**: nothing is offered beside it — one question, one
  // place (task row 107: "Resume? [r]" stood under a task asking its questions; the fifth walk, 2026-11-29: "Merge #19
  // into main?" stood beside the ready card of the CLI you drove, which held the keys, so `m` typed into its box).
  // `row.paused` is that card holding the clock, never the task's own `paused` state.
  if (row.paused) return [];
  const diff = diffOf(id, row);
  // A goal's task lands with its goal, never by itself (the owner's screenshot, 2026-10-27 21:24: `Merge [m]` under g176's
  // own audit task). Where it lands, on the chip that lands it (task row 123): `Merge into main? [m]`.
  // Nor is work merged that lands elsewhere — a plan, a review (`board-waits.ts landsElsewhere`, the board's own rule) —
  // or work whose review is still out (the first-time walk, 2026-11-28: `Merge into main` stood under a review running).
  if (row.state === 'done') return merges(row) ? [...publishOf(id, row), { key: 'm', label: row.landsOn === undefined || row.landsOn === '' ? 'Merge?' : `Merge into ${row.landsOn}?`, line: `/merge ${id}` }, ...diff] : diff;
  // `state === 'paused'` is the task itself stopped — a restart's rows, and a pause the leash took — and carries on
  // with the same line as a failed one (the drive's row 3).
  if (row.state === 'failed' || row.state === 'paused') return resumeOf(id, row, diff);
  // **Work that is going asks you nothing** (the owner, 2026-11-11: a task just started stood under `Pause #1?` with
  // Pause the option Enter took). A chip that ends on `?` is a decision (`offer-card.ts`), and nobody has to decide
  // whether running work should stop: its moves are two quiet shortcuts.
  if (row.state === 'running') return [...diff, { key: 'p', label: 'Pause', line: `/pause ${id}` }];
  if (row.state === 'merged') return [{ key: 'd', label: 'Report', line: `/report ${id}` }];
  return [];
};

type Merging = Pick<OfferInput['tasks'][number], 'state' | 'goal' | 'mode' | 'reviewing'>;
const inGoal = (row: Pick<Merging, 'goal'>): boolean => (row.goal ?? '') !== '';
/** The modes whose finished work is no change of yours to land: they read, and what they say is said. */
const NOTHING_TO_MERGE: ReadonlySet<string> = new Set(['investigate', 'review']);
/** Whether finished work is yours to merge now: your own change, not a goal's part, with no review still out on it. */
const merges = (row: Omit<Merging, 'state'>): boolean => !inGoal(row) && !NOTHING_TO_MERGE.has(row.mode ?? '') && row.reviewing !== true;
/** **Whether a merge is the next move on this work**: the chip's rule (`forTask`), which the report's footer keeps too
 *  (`opened-wire.ts`) — a merged task's report offered "m merge it" (the fifth walk, 2026-11-29). */
export const waitsOnMerge = (row: Merging): boolean => row.state === 'done' && merges(row);

/** **The findings chip, off the task's own review** (`2 findings. Fix them? [y]`): the count its review wrote on the row,
 *  never a number in the reply's words — "14 findings" in an audit's own report drew `Fix them? [y]` under g176's audit
 *  task (the owner's screenshot, 2026-10-27 21:24), and `y` would have filed a fix beside the goal that owns that work.
 *  None for a goal's task (its goal fixes its own), and none once its review filed a fix (`fixedBy`). */
/** Only while the work waits on you (the first-time walk, 2026-11-28: the offer stood on after the merge), and on no card
 *  that asks about it already (`forTask`). */
const foundIn = (row: OfferInput['tasks'][number] | undefined): number => (row?.state !== 'done' || row.paused || inGoal(row) ? 0 : (row.review?.blocking ?? 0) + (row.review?.other ?? 0));
const forFindings = (id: string | null, row: OfferInput['tasks'][number] | undefined): readonly Chip[] => {
  const n = foundIn(row);
  if (id === null || n === 0 || (row?.fixedBy ?? '') !== '') return [];
  const what = `${String(n)} finding${n === 1 ? '' : 's'}`;
  return [{ key: 'y', label: `${what}. Fix ${n === 1 ? 'it' : 'them'}?`, line: `fix the ${what} of #${id}` }];
};
/** **What blocks comes first, a note after the merge** (decision 21: a finding blocks only where it is shown; the walk's
 *  first task put `Fix them` first, Enter's choice, over one note the reviewer itself had set down to a nit). */
const blocks = (row: OfferInput['tasks'][number] | undefined): boolean => (row?.review?.blocking ?? 0) > 0;

/** **A correction you have made before** (task row 93; the owner: "offer a rule when you repeat yourself"): a line that
 *  reads as a standing correction — "don't …", "stop …", "always …" — that went to the model rather than into memory,
 *  said the same way earlier in this conversation. One key keeps it as a rule, with the sigil the router reads as memory.
 *  A chip waits for nobody, so the offer holds nothing up, in full-auto as in manual. */
const CORRECTS = /^(?:please\s+)?(?:don['’]?t|dont|do\s+not|never|stop|quit|avoid|no\s+more|always)\b/iu;
/** How much two lines share, word for word, to be one thing said twice — a word added or dropped, not a new thought. */
const SAME = 0.8;
/** How far back a correction is looked for: a conversation's last lines, not its whole history, on every frame. */
const LOOKED_BACK = 200;
const wordsOf = (line: string): ReadonlySet<string> => new Set(line.toLowerCase().match(/[\p{L}\p{N}'’-]+/gu) ?? []);
const sameWay = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  const both = [...a].filter((w) => b.has(w)).length;
  return both / Math.max(1, a.size + b.size - both) >= SAME;
};
const forRepeat = (i: OfferInput): readonly Chip[] => {
  if (!CORRECTS.test(whereSaid(i.said).line) || typingRule(i.said)) return [];
  const said = wordsOf(i.said);
  return (i.before ?? []).slice(-LOOKED_BACK).some((b) => sameWay(wordsOf(b), said)) ? [{ key: 'k', label: 'You said this before. Keep it as a rule?', line: `# ${i.said}` }] : [];
};

/** **A correction that also reads as a rule is asked about, once** (S47/S67/S108): "Not that edit: never touch the
 *  lockfile" undoes the last edit (`router.ts correctionRest`), and whether what follows should hold for every task
 *  too is the owner's to say, not the router's to guess. One key keeps it; until it is pressed nothing is kept. */
const forCorrection = (i: OfferInput): readonly Chip[] => {
  const rest = correctionRest(i.said) ?? '';
  return rest !== '' && standingLine(rest) ? [{ key: 'k', label: `Keep “${rest}” as a rule too?`, line: `# ${rest}` }] : [];
};

/** **A memory line unsure of its kind, answered** (S47/S67/S108, "when unsure, ask once"): the keeper kept nothing and
 *  asked which (`memory/keep.ts keep`). One key answers, with a line that names its kind; until then nothing is kept. */
const forUnsureKind = (i: OfferInput): readonly Chip[] => {
  const rest = unsureKindRest(i.said);
  return rest === null ? [] : [{ key: 'k', label: 'Keep it as a rule', line: `remember this rule: ${rest}` }, { key: 'f', label: 'As a fact', line: `remember as a fact: ${rest}` }];
};

/** One key each, first offer wins the key. */
const oneKeyEach = (chips: readonly Chip[]): readonly Chip[] => chips.filter((chip, i) => chips.findIndex((other) => other.key === chip.key) === i);

export const offersOf = (i: OfferInput): readonly Chip[] => {
  if (i.reply.trim() === '') return [];
  const id = taskOf(i);
  const row = id === null ? undefined : i.tasks.find((t) => t.taskId === id);
  const findings = forFindings(id, row);
  // A title can be any words; only the daemon's event input makes its status authoritative.
  const failed = LEGACY_WORK_FAILED_NOTICE.test(`${i.said}\n${i.reply}`) || (i.said.startsWith('event: ') && WORK_FAILED_NOTICE.test(i.said));
  const notYet = MUST_FIX.test(i.reply) || failed;
  // A take of what the work made says the file, and keeps it as final: the same key, the same line (the owner, 2026-11-29).
  const task = id !== null && row !== undefined ? forTask(id, row).filter((chip) => !notYet || (chip.key !== 'm' && chip.key !== 'o')).map((chip) => (chip.key === 'm' && row.ask !== undefined ? { ...chip, label: row.ask } : chip)) : [];
  // **The answer to a line never offers that line again** (developer drive, 2026-12-10): "Fix them" chosen drew "3 findings.
  // Fix them?" under its own answer, and a refused `/merge 18` drew "Merge #18 into main?" under the refusal.
  const asked = i.said.trim();
  return oneKeyEach([...(blocks(row) ? [...findings, ...task] : [...task, ...findings]), ...forUnsureKind(i), ...forCorrection(i), ...forRepeat(i)].filter((chip) => chip.line !== asked));
};

/** A task as the chips read it: its state, and whether a card is holding its clock. */
export const offerRow = (tree: { readonly tasks: Readonly<Record<string, Pick<TaskNode, 'state' | 'paused' | 'landsOn' | 'goal' | 'review' | 'mode' | 'stage' | 'summary'> & Partial<Pick<TaskNode, 'brief' | 'publishes' | 'pushed' | 'fixedBy'>>>> }, taskId: string, made?: MadeHeld): OfferInput['tasks'][number] => {
  const t = tree.tasks[taskId];
  if (t === undefined) return { taskId, state: '', paused: false, landsOn: '', goal: '' };
  const ask = madeAsk(madeIn(made, taskId));
  return { taskId, state: t.state, paused: t.paused.open > 0, landsOn: t.landsOn, goal: t.goal, mode: t.mode, reviewing: reviewOut(t), ...(resumeHold(t.summary) === null ? {} : { held: true }), ...(t.state === 'failed' && stoppedByYou(t.summary) ? { stopped: true } : {}), ...(t.review?.state === 'reviewed' ? { review: t.review } : {}), ...(t.fixedBy === undefined ? {} : { fixedBy: t.fixedBy }), ...(ask === null ? {} : { ask }), ...prOf(t) };
};

/** The latest reply's chips, off the room and the tree (R7: one reading for the frame and for the keys): the
 *  last reply that has settled, the line that asked before it — yours, or the daemon's note — and the board.
 *  None while the reply is still streaming, and none once the conversation has moved past it. */
export const latestOffer = (o: { readonly lines: readonly Keyed[]; readonly tree: Tree; readonly selected: string | null; /** The reply whose offer Esc put away (`ui.offerShut`). */ readonly shut?: number; /** Each task's record of what it made (`core/made.ts`). */ readonly made?: MadeHeld; /** The first line heard live after the room was read back (`Screen.heardFrom`): a reply before it was reopened on. */ readonly heardFrom?: number }): readonly Chip[] => {
  const at = o.lines.findLastIndex((l) => l.kind === 'reply');
  const reply = o.lines[at];
  if (reply?.kind !== 'reply' || !reply.done || reply.seq === o.shut) return [];
  const asked = o.lines.slice(0, at).findLastIndex((l) => l.kind === 'you' || l.kind === 'note');
  const said = o.lines[asked];
  const tasks = o.tree.order.map((taskId) => offerRow(o.tree, taskId, o.made));
  const before = o.lines.slice(0, Math.max(0, asked)).flatMap((l) => (l.kind === 'you' ? [l.text] : []));
  return offersOf({ reply: reply.text, said: said?.kind === 'you' || said?.kind === 'note' ? said.text : '', tasks, selected: o.selected, before, memory: reply.memory === true, reopened: reply.seq < (o.heardFrom ?? -Infinity) }).map((chip) => ({ ...chip, at: reply.seq }));
};

type Open = { readonly draft: string; readonly focus: string; readonly attached: string | null; readonly busy: boolean; readonly popup: boolean; readonly card: boolean };
const composerFree = (o: Open): boolean => o.draft === '' && o.focus === 'input' && o.attached === null && !o.busy && !o.popup && !o.card;

/** **The guess at your next line** (task row 96), the latest reply's as its chips are: shown only while that reply is
 *  the latest and has settled, on an empty composer that is yours — not a worker's you addressed, not mid-turn, and
 *  with no popup or card taking the keys (`chipKey`'s own reading). One reading for the frame and the keys (R7): what
 *  Tab takes is what is drawn, and nothing when nothing is. */
export const guessOf = (o: {
  readonly lines: readonly Keyed[];
  readonly guess: Guess | null;
  readonly open: Open;
}): string | null => {
  if (o.guess === null || !composerFree(o.open)) return null;
  // An error's fix has no answer to wait under (task row 118): it stands until the next turn, or its task moves.
  if (o.guess.fix === true) return o.guess.line;
  const reply = o.lines.findLast((l) => l.kind === 'reply');
  return reply?.kind === 'reply' && reply.done && reply.turnId === o.guess.turnId ? o.guess.line : null;
};

/** **Where the offer's `→` stands** (the reference dialogs' ↑/↓, `keymap-offer.ts decisionKey`): the option walked to on
 *  this offer — the index past the options is `Not now` — or **null until you step onto it** (the owner, 2026-11-12:
 *  an offer's letters ran on the first key of a line you meant to type, so `make it faster` merged a task). `↓` on an
 *  empty line steps on; `↑` off its first option steps off again (an index under zero). One reading for the card and
 *  its keys (R7). */
export const offerOnOf = (ui: { readonly offerOn?: { readonly at: number; readonly index: number } }, chips: readonly Chip[]): number | null => (ui.offerOn !== undefined && ui.offerOn.at === chips[0]?.at && ui.offerOn.index >= 0 ? ui.offerOn.index : null);

/** **Whether the offer's letters run**, for the card that draws them and the keys that take them alike (R7; walk 6: the
 *  card drew `m` beside `Merge into main` and `m` was typed into the box): once you stand on it — and in the first run's
 *  dry run at once (`harness/dry-run.ts`: "press d to read the diff, then m to merge it"). A line typed there is held
 *  back with a sentence (`engine/tour.ts`), so no letter is the start of one; with the step-on rule alone `d` was typed
 *  into the composer and the run stopped at its own caption (E163, 2026-11-13). Enter still waits for `↓`; a number takes its option at once. */
export const offerLettersOf = (ui: Parameters<typeof offerOnOf>[0] & { readonly tour: object | null }, chips: readonly Chip[]): boolean => offerOnOf(ui, chips) !== null || ui.tour !== null;
