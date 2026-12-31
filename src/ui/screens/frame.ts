// The whole frame, planned before it is drawn (§4a, R25): one pure function from the client's state to the rows
// on the screen, each row knowing what it stands for. The component paints these rows and nothing else; the
// pointer reads the same rows, so a click lands on what was drawn rather than on an arithmetic copy of it.
//
// No box is drawn anywhere — depth is a background, and every screen is rows in the normal buffer: the room by
// default, or one full screen (tasks, a worker, a review, the transcript, the keys, `/why`, a gate, a plan).
import type { FrontListResult } from '../../core/rpc.js';
import { GUTTERS } from '../../engine/grid.js';
import { type ConversationInput } from '../conversation.js';
import type { Editor } from '../editor.js';
import type { Look } from '../caps.js';
import type { Ui } from '../keymap.js';
import type { Line } from '../markdown.js';
import { HELP_TABLE } from '../keymap-screens.js';

import type { Popup } from '../menu.js';
import { build } from '../paint/lay.js';
import { paintRow, surfaceBackground } from '../paint/paint.js';
import type { Row, RowHit } from '../paint/model.js';
import type { Review } from '../review.js';
import type { Question } from '../state.js';
import { transcriptView, type TranscriptState } from '../transcript.js';
import { cockpitScreen } from './cockpit.js';
import { cockpitFrom } from './cockpit-live.js';
import { keysScreen } from './keys.js';
import { barred, screenOfView } from './opened.js';
import { FOLD_AT, foldGroups, liveTasks, type LiveInput } from './live.js';
import { liveReview } from './live-review.js';
import { liveStream, type Watched } from './live-worker.js';
import { RIGHT } from './parts.js';
import { reviewScreen } from './review.js';
import { tasksWithin } from './tasks.js';
import { streamScreen } from './worker.js';
import { filesScreen } from './files.js';
import { graphScreen } from './graph.js';
import { reposScreen } from './repos.js';
import { filesView, replayWatched } from './live-extra.js';
import type { Extra } from '../live.js';
import type { Stamped } from '../../core/events.js';
import { asciiTwin } from '../paint/twins.js';
import { planReader } from './reader.js';
import type { Motion } from '../../engine/motion.js';
import type { StatusLine } from '../status.js';
import type { ImageProtocol } from '../paint/image.js';
import { modelOf } from '../worker-model.js';

/** One drawn line: its spans, what it stands for, and the row it was painted from where there was one (E60 reads inks). */
export type Painted = { readonly line: Line; readonly hit: RowHit | null; readonly row?: Row; /** A picture placed at this row (T18 row 9): the painter draws it after the text, at the column the row says. */ readonly picture?: Row['picture']; /** The row the developer types into. Marked so a keystroke can repaint one row instead of replanning the whole frame (2.1d ii). */ readonly composer?: true; /** The column this row leaves the terminal's own cursor at, shown: a worker's screen, attached. */ readonly caret?: number; /** The row's own ground, so the pad that fills it to the terminal's width has a colour even when the row has no spans (2.1b iii). */ readonly bg?: string; /** Drawn from the window's own left edge, gutter and all: the floor's rows, so the rail's block starts where the window does. */ readonly bleed?: true };

export type FrameInput = {
  readonly size: { readonly rows: number; readonly columns: number };
  readonly look: Look;
  readonly repo: readonly string[];
  readonly cwd: string;
  /** The attached repo's full path (17.1): what a foreign card and the repos screen compare against, never a name. */
  readonly repoPath: string;
  /** The daemon runs on another machine (`briefy --host`): `repoPath` is a path there, so nothing links into it. */
  readonly elsewhere?: true;
  readonly live: LiveInput;
  readonly conversation: ConversationInput;
  /** The transcript above the live turn, already wrapped by the client to this width. */
  readonly wrapped: readonly Line[];
  /** The same conversation wrapped to the floor's live pane, which is what that pane draws when no worker is
   *  selected (17.3). Wrapped by the client, and memoised there: re-wrapping four hundred lines inside every
   *  frame is what E36 measures, and the room has always had its own rows handed to it the same way. */
  readonly talk: readonly Row[];
  /** How many rows have left its top with lines the room no longer keeps (`cockpit-talk.ts rewrapped`). */
  readonly talkRetired: number;
  readonly ui: Ui;
  readonly editor: Editor;
  /** Your own draft while a card has the line (`engine/card-line.ts`), and what you left typed in cards' rows. */
  readonly draft?: Editor;
  readonly cardWords?: Readonly<Record<string, Editor>>;
  readonly placeholder: string;
  /** The guess at your next line (task row 96), drawn dim in its place on an empty composer; null or absent, none. */
  readonly guess?: string | null;
  /** The action bar's whole line, derived once (P2): the bar draws it and the reader says it. */
  readonly status: StatusLine;
  readonly popup: Popup;
  readonly question: Question | null;
  /** How many cards wait, the one drawn included: the dialog says how many more stand behind it. Absent, one. */
  readonly cards?: number;
  readonly review: Review | null;
  readonly watched: Watched;
  readonly transcript: { readonly state: TranscriptState; readonly lines: readonly Line[] } | null;
  readonly fronts: FrontListResult | null;
  /** The adapters whose workers run on a real terminal (M17 17.2): the floor offers their keys (17.3). */
  readonly terminals: readonly string[];
  /** How the glyphs are drawn: as the spec's, as ASCII twins, or read out as words (caps.ts). */
  readonly glyphs: { readonly ascii: boolean; readonly reader: boolean };
  /** How a picture is drawn, if at all (T18 row 9): a pane lays a picture's box out to it, or says its size. */
  readonly images: ImageProtocol;
  /** What the 13.8 screens draw from: the repo's files and the fetched preview, the repos, a task's stored events. */
  /** What the 13.8 screens draw from — the files, the preview, the repos, the attached worker's terminal (17.2), the
   *  task's diff and outcome (17.3) — and a task's stored events, replayed to the point scrubbed to. */
  readonly extra: Pick<Extra, 'files' | 'preview' | 'previewFailed' | 'repos' | 'prs' | 'screens' | 'diff' | 'outcomes' | 'boardReads'> & { readonly replay: readonly Stamped[] | null; readonly settings?: Extra['settings']; readonly day?: Extra['day']; readonly chat?: Extra['chat'] };
  /** Where every moving thing is this frame (UITodo WP-C): settled, the frame is the state's own. */
  readonly motion: Motion;
};

/** Banner, composer, hint bar. */
const CHROME = 3;
/** The rows a worker's screen keeps around its timeline: head, two blanks, in-force, instruments — no key strip (slice 6a). */
const STREAM_CHROME = 5;
/** **The columns every full screen is laid out to**: the terminal's less both gutters, which every row is painted
 *  between (`engine/grid.ts composeRow`). Laid out to one gutter less — `columns - 1`, meant as air at the right edge
 *  — each screen's last column fell under the right gutter: the `?` sheet read `esc bac`, `and i`, `spli` (the
 *  first-time walk, 2026-11-28), and so did the task list, a worker's screen, the transcript's keys, the graph and
 *  the repos. One width for all of them, so no screen is cut by its own air again. */
const screenCols = (f: FrameInput): number => Math.max(1, f.size.columns - GUTTERS);
const TRANSCRIPT_KEYS = '/ search · n N · j k · g G · { } · q';
/** The task rows the default screen carries: what needs you, what is running and what is waiting on a slot —
 *  never the whole board, which is what `^T` is for. */
// `working` is deliberately absent — running work is the S1 live block beside the composer, and the same fact
// twice on one screen is noise. `ready` is deliberately present (UITodo A1/S4): a finished branch waiting on
// /merge outranks queued work, and its absence here was why "done" ever needed a prose note.
// `failed` is present for the same reason `ready` is: a task that died needs you as much as one that finished.
const paint = (r: Row, look: Look): Painted => {
  const bg = surfaceBackground(r.surface, look);
  return { line: paintRow(r, look), hit: r.hit ?? null, row: r, ...(bg === null ? {} : { bg }), ...(r.picture === undefined ? {} : { picture: r.picture }) };
};
/** The rows that fill the bottom of a screen. They are part of the room, so they wear the room's ground — a
 *  blank row that keeps the terminal's own colour is the seam this whole change is about (2.1b iii). */
const blank = (look: Look) => (): Painted => onBase([], look);

/** A row that was wrapped rather than built — a conversation line, a transcript line — still belongs to the room
 *  and wears its ground. Every row in a frame has a background or the screen shows a seam where two kinds meet. */
const onBase = (line: Line, look: Look): Painted => {
  const bg = surfaceBackground('base', look);
  return { line, hit: null, ...(bg === null ? {} : { bg }) };
};

/** Rows cut to the terminal and padded to its height, so a full screen replaces the room rather than scrolling it. */
const full = (rows: readonly Row[], f: FrameInput): readonly Painted[] => {
  const drawn = rows.slice(0, f.size.rows).map((r) => paint(r, f.look));
  return [...drawn, ...Array.from({ length: Math.max(0, f.size.rows - drawn.length) }, blank(f.look))];
};

/** The room's task rows and live blocks share a third of the height; the conversation keeps the rest: eight ready rows,
 *  two queued and two blocks would take seventy percent of the screen. */
/** Conversation rows get whatever the banner, the tasks, the composer and the hint bar leave. */
/** The cockpit, full-bleed: the sidebar is a region with its own ground, and a gutter under it shifted every
 *  column right by one and ate the last (found by driving it, R27). It is the surface — there is no other. */
const cockpit = (f: FrameInput): readonly Painted[] => {
  const screen = cockpitScreen(cockpitFrom(f));
  const painted = full(screen.rows, f).map((r) => ({ ...r, bleed: true as const }));
  // Which row the composer is on is the pane's own answer (`Screen.composerRow`), never counted back from the
  // bottom here: that copy of the pane's layout went stale the moment the composer grew its blank row.
  const caretAt = screen.composerRow ?? -1;
  // The worker's own cursor, where the worker put it: the terminal's real one is placed there and shown, so an
  // attached pane blinks where the program thinks it is rather than wherever we last drew. With nothing attached
  // the caret is the composer's own, at the column the line has reached — a line you type into with no cursor on
  // it is the one thing every terminal has always had (§1, defect 5).
  const caret = screen.caret;
  return painted.map((r, i) => ({ ...r, ...(i === caretAt ? { composer: true as const } : {}), ...(caret?.row === i ? { caret: caret.col } : {}) }));
};

/** S4 as a screen of its own, folded to the room it has. The unfolded form was `/board`'s and went with the
 *  command (pass 4 §1): the sidebar is the board, and a screen that leaves the cockpit to list every task is
 *  what the audit cut. */
const tasksFull = (f: FrameInput): readonly Row[] => {
  const model = { ...liveTasks(f.live), width: screenCols(f) };
  // No key strip under it (slice 6a): a row's keys are the `?` overlay's, read off the router that runs them.
  return tasksWithin(model, foldGroups(model, Math.max(FOLD_AT, f.size.rows - CHROME), f.live), f.size.rows);
};

/** What the worker screen replays, if anything: the stored events up to the point scrubbed to, and the caption. */
const replayOf = (f: FrameInput): { readonly watched: Watched; readonly where: string } | null => {
  if (f.ui.replay === null || f.extra.replay === null) return null;
  const total = f.extra.replay.length;
  const at = f.ui.replay.at < 0 ? total : Math.min(total, f.ui.replay.at + 1);
  return { watched: replayWatched(f.extra.replay, f.ui.replay.at), where: `replay · ${String(at)} of ${String(total)} · ← →` };
};

/** S7 from the live timeline — or, replaying, from the task's stored events up to the point you scrubbed to. */
const workerFull = (f: FrameInput, taskId: string): readonly Row[] => {
  const replay = replayOf(f);
  const stream = liveStream({ tree: f.live.tree, taskId, watched: replay?.watched ?? f.watched, now: f.live.now });
  return streamScreen({ ...stream, where: replay?.where ?? stream.where, calls: stream.calls.slice(-Math.max(1, f.size.rows - STREAM_CHROME)) }, { to: Math.max(RIGHT, screenCols(f)) }).rows;
};

const filesFull = (f: FrameInput): readonly Row[] => filesScreen(filesView({ repo: f.cwd, files: f.extra.files, state: f.ui.files ?? { query: '', index: 0, top: 0, from: 'input' }, preview: f.extra.preview, failed: f.extra.previewFailed, size: f.size })).rows;

export const reviewFull = (f: FrameInput, r: Review): ReturnType<typeof reviewScreen> =>
  reviewScreen(liveReview({ review: r, brief: f.live.tree.tasks[r.taskId]?.brief.split('\n')[0] ?? '', worker: modelOf(Object.values(f.live.tree.workers).find((w) => w.taskId === r.taskId) ?? { model: '' }) }), screenCols(f), { rows: f.size.rows, top: r.top });

/** The whole conversation from the store, less-style: a header with the search, the lines in view, the keys. */
const transcriptFull = (f: FrameInput, t: NonNullable<FrameInput['transcript']>): readonly Painted[] => {
  const bar = t.state.searching ? `/${t.state.query}` : `${String(t.state.matches.length)} matches`;
  const head = build('raise').put('plain', ' ').put('t1', 'transcript').put('plain', '  ').put('t3', bar).endAt(screenCols(f), 't4', TRANSCRIPT_KEYS).row();
  const body = transcriptView(t.state, t.lines, f.size.rows - 1);
  return [paint(head, f.look), ...body.map((line) => onBase(line, f.look)), ...Array.from({ length: Math.max(0, f.size.rows - 1 - body.length) }, blank(f.look))];
};

/** The full screen each focus draws, or null where the room is drawn (the composer, a card, the transcript). */
const SCREENS: Readonly<Record<Ui['focus'], (f: FrameInput) => readonly Row[] | null>> = {
  help: (f) => {
    const surface = f.ui.keysOn ?? 'chat';
    return keysScreen(HELP_TABLE, screenCols(f), surface, { at: f.ui.keysAt, height: f.size.rows }).rows;
  },
  agents: tasksFull,
  worker: (f) => (f.ui.selected === null ? tasksFull(f) : workerFull(f, f.ui.selected)),
  // **Attached is not a screen.** The pane already *is* the worker's terminal (§0, §1), so taking its keys
  // changes who the bytes go to and nothing else: the sidebar, the strip and the other panes stay where they
  // are. It used to open a full screen over the cockpit, which is the surface changing shape under a keystroke.
  pty: () => null,
  review: (f) => (f.review === null ? null : reviewFull(f, f.review).rows),
  files: filesFull,
  graph: (f) => graphScreen(f.live, screenCols(f)).rows,
  repos: (f) => reposScreen({ repos: f.extra.repos, index: Math.min(f.ui.repoIndex, Math.max(0, f.extra.repos.length - 1)), width: screenCols(f), mine: f.repoPath }).rows,
  transcript: () => null,
  input: () => null,
  card: () => null,
};

/** A frame's named screen, built once: the frame and the pointer both ask for it (task row 71). */
const built = new WeakMap<FrameInput, readonly Row[] | null>();

/** **An event opens a dialog, not a screen** (§1). A plan card used to route to S6's full screen, which put the
 *  sidebar, the crew, the strip and every pane off the terminal for a question about a worker you could then no
 *  longer see — and the cockpit is the only screen (M17). S2, S3 and S6 stay as screens for `briefy screens` and
 *  for a client with none; the cockpit draws them as `cockpit-event.ts`'s dialogs, over everything else. */
const screenFor = (f: FrameInput): readonly Row[] | null => {
  if (!built.has(f)) built.set(f, SCREENS[f.ui.focus](f));
  return built.get(f) ?? null;
};

/** Whether a named screen covers the cockpit in this frame — the reading `drawn` makes — so a press and the
 *  pointer's shape answer for what is drawn (task row 71): the keys screen let a click through to the sidebar
 *  hidden under it, and moved the session to that repo. */
export const screenUp = (f: FrameInput): boolean => (f.ui.focus === 'transcript' && f.transcript !== null) || screenFor(f) !== null;

/** …and in **screen-reader mode a dialog is not a thing you can look at**, so the three event screens are read
 *  out row by row exactly as they were: a reader has no dialog, it has a place in a linear text. Routing the
 *  cockpit's dialogs and leaving the reader with `screenFor`'s `null` made `/why` and the gate announce *nothing
 *  at all* and cut a plan card down to one sentence (R20 review, blocker). E62 gates the mode; this is why S2,
 *  S3 and S6 are still built. */
const readerScreen = (f: FrameInput): readonly Row[] | null => (f.ui.screen === null ? screenFor(f) : screenOfView(barred(f.ui.screen, f.ui.surface), undefined, { tasks: f.live.tree.tasks, goals: f.conversation.screen.names }).rows);

const twinned = (r: Painted): Painted => ({ ...r, line: r.line.map((s) => ({ ...s, text: asciiTwin(s.text) })) });

const drawn = (f: FrameInput): readonly Painted[] => {
  if (f.ui.focus === 'transcript' && f.transcript !== null) return transcriptFull(f, f.transcript);
  const screen = screenFor(f);
  // The cockpit is the surface. A named screen — the tasks board, the review, a plan — still opens over it,
  // and everything else is the cockpit itself, at whatever width the terminal is.
  return screen === null ? cockpit(f) : full(screen, f);
};

/** Every row the client draws this frame, top to bottom, with what each one stands for. */
/** Every row the client draws this frame. **Nothing lights under the pointer**: herdr draws no hover and §0 and
 *  §3 both say so outright. The floor lit the row the mouse was over, which needed any-motion reporting on and a
 *  repaint per cell crossed; what replaces it is the thing herdr actually has — one focused pane wearing the
 *  accent, and a selected row wearing `selectionBg`. */
export const planFrame = (f: FrameInput): readonly Painted[] => {
  const planned = f.glyphs.reader ? planReader(f, f.ui.focus === 'transcript' ? null : readerScreen(f)) : drawn(f);
  return f.glyphs.ascii ? planned.map(twinned) : planned;
};
