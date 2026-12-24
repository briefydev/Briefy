// The pane's reading of each row of a worker's timeline as a call (T18 row 2; the design, 2026-10-22): its kind, its
// state, how long it took, its words in the call's tense, its lines and its change — and a leg's checkpoint as its one
// hand-over line. The timeline itself, reduced from the bus, is `live-worker.ts`'s; this only reads it for drawing.
import { c, type Ink } from '../paint/model.js';
import { took } from '../paint/units.js';
import type { Tree } from '../tree.js';
import type { RowChange } from '../../core/board-row.js';
import type { Picture } from '../images.js';
import type { ImageProtocol } from '../paint/image.js';
import { crashedIn } from '../../core/check-words.js';
import { specSaid } from '../spec-said.js';
import { lookedAt, workerCallPhrases } from '../doing-words.js';
import { handoverWords } from './chat.js';
import { counted } from './parts.js';
import { pictureFold } from './picture-rows.js';
import type { Seen } from './live-worker.js';
import { runningClock, type ToolKind, type ToolRow, type ToolState } from './tool-rows.js';
import type { Stream } from './worker.js';
import { isCall, spoken, waitedOn } from './worker-thinking.js';

/** How the task the timeline is of ran: its span, and whether it failed — what its done card says. */
export type Ended = { readonly span: string; readonly word: string; /** The task's change as git counts it (`done-card.ts`), where the row holds it. */ readonly change?: RowChange };

/** The tools' ink on the pane: the dim step, the count bold (the owner, 2026-09-16). */
const TOOL: Ink = 't3';

/** Which leg of its task a checkpoint closed (S265): its worker's place among the task's workers, 1-based; 0 unknown. */
export const legOf = (task: Tree['tasks'][string] | undefined, id: string): number => (id.startsWith('checkpoint:') ? (task?.workers.indexOf(id.slice('checkpoint:'.length)) ?? -1) + 1 : 0);


/** A check that failed is the one call the pane colours. */
const stopped = (s: Seen): boolean => s.fact.kind === 'exit' && s.fact.code !== 0;

/** What a call's answer is on the row: its one line, counted; folded away by a press; or nothing yet. */
const gaveOf = (s: Seen, o: { readonly shut: boolean }): Pick<Stream['calls'][number], 'result' | 'folded'> => {
  if (s.gave === undefined || s.gave.tail === '') return {};
  if (o.shut) return { folded: true };
  // A failure's one line is said whole (`tool-rows.ts resultRow` wraps it): its tail is cut for a row, and a refusal
  // read `…forbidden by rule: discount.js is disallowe…` (seen live 2026-11-27).
  const [only] = s.gave.lines;
  return { result: s.gave.ok ? counted(s.gave.tail, TOOL) : [c('fail', s.gave.lines.length === 1 && only !== undefined ? only : s.gave.tail)] };
};

/** A row's words: a worker's own say its spec lines as a person reads them (`spec-said.ts`); a call's subject is its own. */
const wordsOf = (s: Seen): string => (s.verb === '' ? specSaid(s.subject) : s.subject);

const callOf = (s: Seen, o: { readonly open: boolean; readonly shut: boolean; readonly tool: ToolRow | null; readonly leg: number; readonly ended: Ended; readonly decisions: boolean }): Stream['calls'][number] => {
  if (s.handover !== undefined) return handoverOf(s, o.leg);
  // The subject keeps the report's words for every surface that reads a call as words; the pane draws the card.
  if (s.report !== undefined && s.id !== undefined) return { verb: '', subject: [c('t2', s.subject)], fact: { kind: 'none' }, id: s.id, done: { report: s.report, id: s.id, open: o.decisions, ...o.ended } };
  return {
    verb: s.verb,
    subject: [c(s.ink ?? TOOL, wordsOf(s))],
    ...landedOf(s, o),
    ...(s.id === undefined ? {} : { id: s.id }),
    ink: s.ink ?? (stopped(s) ? 'fail' : TOOL),
    ...gaveOf(s, o),
    ...(o.tool === null ? {} : { tool: o.tool }),
    ...(s.thought === undefined ? {} : { mark: THOUGHT_MARK }),
  };
};

const neverRan = (s: Seen): boolean => s.gave?.refused === true;

/** **An edit that was answered no changed nothing**: its counts and its lines are what it asked for, never what the
 *  file holds. They were drawn as a change that landed — `+2 −0`, two green lines — under the rule that refused it
 *  (seen live 2026-11-27). Its row keeps its words and its reason. A call refused before it ran did nothing either,
 *  whether its change came as text or only as counts. */
const refused = (s: Seen): boolean => neverRan(s) || (s.edit !== undefined && s.gave?.ok === false);

/** A call's fact and, for an edit, its change — neither where the edit was refused. */
const landedOf = (s: Seen, o: { readonly open: boolean }): Pick<Stream['calls'][number], 'fact' | 'edit'> => (refused(s) ? { fact: { kind: 'none' } } : { fact: s.fact, ...editOf(s, o) });

/** An edit's change, numbered where its answer said where it starts (the CLI's own patch). */
const editOf = (s: Seen, o: { readonly open: boolean }): Pick<Stream['calls'][number], 'edit'> => {
  if (s.edit === undefined) return {};
  return { edit: { change: s.gave?.start === undefined ? s.edit : { ...s.edit, start: s.gave.start }, open: o.open } };
};

/** A thought's own glyph, the reference CLI's `✻` for a stretch it thought. */
const THOUGHT_MARK = '✻';

/** A leg's checkpoint as its one line (`chat.ts handoverRow`): which step handed over, what it did last, what is next. */
const handoverOf = (s: Seen, leg: number): Stream['calls'][number] => {
  const handover = { leg, ...(s.handover ?? { done: '', next: '' }) };
  return { verb: '', subject: [c('t3', handoverWords(handover))], fact: { kind: 'none' }, ink: 't3', handover, ...(s.id === undefined ? {} : { id: s.id }) };
};

/** The kinds the pane draws apart (T18 row 2): a command is a block with its last lines, a sub-agent nests its
 *  calls, everything else — a read, a grep, a check, an edit with its hunk — is one line with its duration. */
const KIND: Readonly<Record<string, ToolKind>> = { bash: 'block', agent: 'agent' };
/** A refused call has no output to draw as a block: its reason is said whole on the row under it. */
const kindOf = (s: Seen): ToolKind => (neverRan(s) ? 'inline' : (KIND[s.verb] ?? 'inline'));

/** Where a call stands. A call with no answer while the task runs is running — or waiting, when it is the last
 *  such call and a card is open for the task: the card was raised by the hook on that very call. A call whose
 *  answer said no, whose test runner counted failures, whose program crashed, or a check that did not pass, failed.
 *  Everything else is done — including a call that never answered on a task that has stopped, because nothing is coming. */
const failedOf = (s: Seen): boolean => stopped(s) || (s.gave !== undefined && (!s.gave.ok || (s.gave.tests?.failed ?? 0) > 0)) || crashed(s);

/** **A command that ran a program which died on an uncaught error**, read off its output where its exit could not say:
 *  piped into `head`, the shell's exit is `head`'s (`check-words.ts crashedIn`). Never a command that only looks — `cat`
 *  of a log that holds a crash printed it, it did not crash — nor a run whose runner counted its tests, which says itself. */
const crashed = (s: Seen): boolean => s.verb === 'bash' && s.gave?.ok === true && s.gave.tests === undefined && lookedAt(s) === null && crashedIn(s.gave.lines);
const stateOf = (s: Seen, o: { readonly running: boolean; readonly waitingOn: boolean }): ToolState => {
  if (failedOf(s)) return 'failed';
  // A check's row is a run that has ended: it is never out.
  if (s.gave !== undefined || !o.running || s.verb === 'check') return 'done';
  return o.waitingOn ? 'waiting' : 'running';
};

/** How long it has taken: what it took once it answered, and while it runs a clock from when it started, which the
 *  pane ticks (`stream-pane.ts lit`, design 286 slice 10) — and `⇣` where it was sent to the background. The start
 *  is the call's own stamp and `now` is the frame's, off the client's one clock (`ClientProps.now`): a stand that
 *  stamps at 0 boots its client on its own clock, or the call reads the wall's age of the epoch (E52 S8). */
const tookOf = (s: Seen, state: ToolState, now: number): Pick<ToolRow, 'took' | 'since' | 'background'> => {
  if (s.gave !== undefined) return { took: took(Math.max(0, s.gave.at - s.at)) };
  if (state !== 'running') return {};
  const background = s.background === true ? { background: true } : {};
  return { took: runningClock(now - s.at, now), since: s.at, ...background };
};

/** The call in its words, its tense the call's state. Commands keep their original bytes for disclosure. */
const descriptionOf = (s: Seen, state: ToolState): Pick<ToolRow, 'said' | 'command'> => ({
  said: workerCallPhrases(s, neverRan(s) ? 'refused' : state),
  ...(s.command === undefined || s.command.trim() === '' ? {} : { command: s.command }),
});

/** The pane's reading of one call (T18 row 2). A note — the worker's own words — is not a tool and gets none. */
const toolOf = (s: Seen, o: { readonly running: boolean; readonly waitingOn: boolean; readonly expanded: boolean; readonly commandOpen: boolean; readonly picture: Picture | undefined; readonly grown: boolean; readonly room: number | undefined; readonly images: ImageProtocol; readonly now: number }): ToolRow | null => {
  if (!isCall(s)) return null;
  const state = stateOf(s, o);
  return {
    kind: kindOf(s),
    state,
    ...tookOf(s, state, o.now),
    lines: s.gave?.lines ?? [],
    ...(s.gave?.tests === undefined ? {} : { tests: s.gave.tests }),
    depth: s.parent === undefined ? 0 : 1,
    expanded: o.expanded,
    commandOpen: o.commandOpen,
    ...descriptionOf(s, state),
    ...(o.picture === undefined ? {} : { picture: o.picture, images: o.images, pictureFold: { id: pictureFold(s.id ?? ''), open: o.grown }, room: o.room }),
  };
};

/** The picture a call gave back, and whether a press left it grown. */
const pictureOf = (id: string | undefined, folds: Readonly<Record<string, boolean>>, o: { readonly taskId: string; readonly pictures: Readonly<Record<string, Picture>> }): { readonly picture: Picture | undefined; readonly grown: boolean } =>
  id === undefined ? { picture: undefined, grown: false } : { picture: o.pictures[id], grown: folds[`${o.taskId}:${pictureFold(id)}`] === true };

/** **Changes come forward** (the design, 2026-10-22): every edit is open — its change drawn under it, twelve lines and
 *  the cut that names `ctrl+o` — where the pane once kept only the latest open (2026-09-15), because looking around now
 *  folds to a line and an edit is what the pane is for. A fold you set with a press (slice #2) overrides that for its
 *  call: open or shut, by the task and the call, and a shut call with only a result keeps its row alone; `details`
 *  (`ctrl+o`) opens every call's lines. One map, read here for every surface that draws the calls. Each call also
 *  carries the pane's reading of it (T18 row 2): its kind, its state, its duration, its lines. */
export const callsOf = (seen: readonly Seen[], folds: Readonly<Record<string, boolean>>, o: { readonly taskId: string; readonly running: boolean; readonly waiting: boolean; readonly pictures: Readonly<Record<string, Picture>>; readonly images: ImageProtocol; readonly room?: number | undefined; readonly now: number; readonly details: boolean; readonly legOf: (id: string) => number; readonly ended: Ended }): Stream['calls'] => {
  const unanswered = seen.findLastIndex(waitedOn);
  return seen.map((s, i) => {
    const fold = s.id === undefined ? undefined : folds[`${o.taskId}:${s.id}`];
    const tool = toolOf(s, { running: o.running, waitingOn: o.waiting && i === unanswered, expanded: fold ?? o.details, commandOpen: s.id !== undefined && folds[`${o.taskId}:${s.id}:command`] === true, ...pictureOf(s.id, folds, o), room: o.room, images: o.images, now: o.now });
    const decisions = s.id !== undefined && (folds[`${o.taskId}:${s.id}:decisions`] ?? o.details);
    return callOf(spoken(s), { open: fold ?? true, shut: fold === false, tool, leg: s.id === undefined ? 0 : o.legOf(s.id), ended: o.ended, decisions });
  });
};
