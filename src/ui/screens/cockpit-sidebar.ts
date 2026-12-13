// The cockpit's sidebar (the herdr brief, step "sidebar"), drawn into a rectangle rather than a column of rows.
//
// Two sections split by a ratio, a one-row divider between them, two rows an entry and no gap, truncated at the
// end and never wrapped. The words are ours — herdr's `spaces` and `agents` are our `repos` and `workers` — and
// the geometry is herdr's to the column. State is a glyph *and* a colour *and* a word, never a colour alone, so
// the sidebar survives sixteen colours and monochrome the way every other screen here does.
//
// Read from `client/shell/sidebar.rs` rather than from the brief: the group toggle is right-aligned in `accent`
// (`sidebar.rs:321-336`), which the brief names without placing, and the row grounds fall through selected →
// dragged → focused → the sidebar's own (`sidebar.rs:302-309`).
import { between, build, takeCells } from '../paint/lay.js';
import { groundOf, inkOf, type ChromeInk } from '../theme.js';
import { listBar, litOf, THUMB, TRACK, type Lit, type Windowed } from './scroll.js';
import { bold, c, type Cell, type Ink, type Row, type Surface } from '../paint/model.js';
import type { Rect } from './layout.js';
import { footCells, footRows } from './sidebar-foot.js';
import { lifted, liftRows, lipRow } from './sidebar-lift.js';
import { BAR_COLUMN, countSpans, countsOf, crewEntries, crewHeader, emptyRows, fitLabel, fitParts, foldCells, foldRows, INDENT, INSET, line, type CrewCounts, type CrewEntry, type CrewFilter, type Fold } from './sidebar-crew.js';

/** herdr's `AgentStatus`, and three words of our own. `unknown` is a pane with nothing recognised in it, not an
 *  error. **`stopping` is the sixth**: a worker you told to stop and that has not stopped yet (P5). The reference
 *  has no such state because it never asks a worker to stop — it kills the pane — and `/kill` here only *asks*
 *  (`harness/tasks.ts` `stopNow`), so there is an interval with a name and this is it. **`failed` and `merged`
 *  are the seventh and eighth** (row 20, 2026-09-16): a finished row stays in the crew until the owner removes it,
 *  so a row that is over wears the word it ended on — `failed` is not `blocked`, nothing there is waiting on you,
 *  and `merged` is the one state a task reaches after `done`. herdr's rows never outlive their pane, so it has no
 *  such words. This module is the one owner of how each state is spelled, coloured and marked (R7); nothing else
 *  writes these words. */
/** **`paused` is the ninth** (2026-09-22 drive, row 3): a task whose worker is gone and that carries on when you
 *  type `/resume <id>` — a restart's rows, and a pause the leash took. herdr has no such state either; its rows
 *  die with their pane. Until this the sidebar drew those rows off the worker the replay had last said started,
 *  so a repo whose every task a `kill -9` had paused read `working` with a live glyph. */
/** **`starting` is the tenth** (row 59): a task whose slot is taken and whose spec and worker are being made — 15 s
 *  of a goal's first task, with no row in the crew at all until its worker started. A row stands for it from the
 *  first second, on a hollow mark: the hue it will work in, with nothing running yet. */
export type State = 'working' | 'starting' | 'stopping' | 'blocked' | 'paused' | 'closed' | 'done' | 'failed' | 'stopped' | 'merged' | 'idle' | 'unknown';


/** Dots is herdr's default: one glyph for working, blocked and done, and the colour carries which. The symbols
 *  style spends a glyph on each instead, for a terminal whose colours you do not trust. */
const DOTS: Readonly<Record<State, string>> = { working: '●', starting: '○', stopping: '●', blocked: '●', paused: '●', closed: '○', done: '●', failed: '●', stopped: '●', merged: '●', idle: '○', unknown: '·' };
const SYMBOLS: Readonly<Record<State, string>> = { working: '◐', starting: '◔', stopping: '◒', blocked: '×', paused: '◌', closed: '□', done: '✓', failed: '×', stopped: '■', merged: '✓', idle: '○', unknown: '·' };
/** herdr's `status_color` (`client/shell.rs:241-253`), token for token. Ours read `working` as the accent and
 *  `done` as green until the colour gate ran: the accent is *where your keys are*, and spending it on a state
 *  left the two unreadable together. Yellow works, teal is finished, green is idle, red is stuck — and since
 *  T17 each token is its own ink (`busy`, `teal`, `ok`, `fail`, and `stop` since row 67), so no state moves with the
 *  accent, `warn` or `you`. */
const STATE_INK: Readonly<Record<State, Ink>> = {
  // A worker being made wears the hue it will work in (row 59); its hollow mark is what says nothing runs yet.
  working: inkOf('yellow'), starting: inkOf('yellow'),
  // `peach`'s ink is `stop`: a stop is the one state on this list that is there because you asked for it.
  stopping: inkOf('peach'),
  // …and so is a pause, from the other side: it is waiting on you to type the line that lifts it.
  paused: inkOf('peach'),
  // …and a room whose CLI you closed: nothing runs until you say a word (2026-10-01).
  closed: inkOf('peach'),
  blocked: inkOf('red'),
  done: inkOf('teal'),
  // A row that ended badly is marked as a stuck one is, and one that landed as a finished one: the word tells
  // them apart, the mark keeps herdr's four hues.
  failed: inkOf('red'),
  // A stop you made is over, not stuck (T66 row 2): the hue of the stop you asked for, never the failure's red.
  stopped: inkOf('peach'),
  merged: inkOf('teal'),
  idle: inkOf('green'),
  unknown: inkOf('overlay0'),
};

export const markOf = (s: State, style: 'dots' | 'symbols' = 'dots'): Cell => c(STATE_INK[s], (style === 'dots' ? DOTS : SYMBOLS)[s]);

export type Repo = {
  readonly name: string;
  /** Where the repo is on disk: what a click on its row moves the session to, never the name. */
  readonly path?: string;
  readonly branch: string;
  /** What git makes of the folder (§4b). Absent means a repo with commits, which is what a branch already says. */
  readonly git?: 'unborn' | 'none' | 'unknown';
  /** The folder's own process stopped past its restarts (`harness/repo-hosts.ts`) and is not started again: the
   *  second line says so where the branch would be, as a failed row's mark does. Absent while it runs. */
  readonly host?: 'failed';
  /** The folder this repo sits in, home-shortened (`~/Desktop`) — set only when another row shares its name, and
   *  then the second line carries it after the branch: `main · ~/Desktop` (§P4). Two rows reading `f2` with the
   *  same branch under both are two rows you cannot tell apart, and one of them is a project you are not in. */
  readonly parent?: string;
  readonly ahead?: number;
  readonly behind?: number;
  readonly state: State;
  readonly selected?: boolean;
  readonly focused?: boolean;
  readonly dragged?: boolean;
  /** A repo with worktrees under it carries a toggle at its right edge. */
  readonly group?: 'collapsed' | 'expanded';
  /** Drawn under its parent with a corner, and hidden while the parent is collapsed. */
  readonly child?: boolean;
};

export type Worker = {
  /** The task the worker is running: what a click on its row selects. */
  readonly taskId?: string;
  readonly host: string;
  readonly repo: string;
  /** **Your name for it** (task row 66), drawn where its repo is: every row of the crew is this repo's, so the repo told
   *  one row from the next nothing (the owner's five rows all read `p_new`). Absent while it has none. */
  readonly name?: string;
  readonly tab: string;
  readonly label: string;
  readonly state: State;
  readonly selected?: boolean;
  readonly focused?: boolean;
  /** Its mark as drawn where it is work in progress: breathing in the state's hue (`paint/moving.ts`, the alive design,
   *  2026-10-23); absent, the state's still mark. */
  readonly mark?: Cell;
};

export type Sidebar = {
  readonly repos: readonly Repo[];
  readonly workers: readonly Worker[];
  readonly collapsed?: boolean;
  /** Where the divider sits between the two sections; herdr's default is the middle. */
  readonly split?: number;
  /** The first **row** each half shows. A half is a list that starts at the top; it scrolls by rows, as a pane
   *  does, because whole entries (three rows a step) jumped under the wheel (the owner, 2026-09-23). */
  readonly reposFrom?: number;
  readonly workersFrom?: number;
  readonly style?: 'dots' | 'symbols';
  /** `≡ settings` at the left of the last row and `✕ exit` at its right, against the `«` (task rows 70 and 100,
   *  `sidebar-foot.ts`), and whether the settings dialog is open. Absent, the row holds the `«` alone — a folded or
   *  narrow sidebar, and every golden. */
  readonly foot?: 'shut' | 'open';
  /** The settled rows, folded into one at the crew's end (`sidebar-crew.ts`): absent where there are none, or
   *  where a filter shows them. */
  readonly fold?: Fold;
  /** The whole crew's counts on the workers header; absent, they are added up from the rows (`countsOf`). */
  readonly counts?: CrewCounts;
  /** The count this client picked, whose rows alone the crew shows. Absent or null: every row. */
  readonly filter?: CrewFilter | null;
  /** Frames left of each half's scroll mark's light (`scroll.ts GLOW`): the half was just scrolled. */
  readonly glow?: Readonly<Record<string, number>>;
};

const HEADER_ROWS = 1;
const DIVIDER_ROWS = 1;
/** An entry is two rows: the name and its detail (`repoRows`, `workerRows`, and the design system L1). */
const ENTRY_ROWS = 2;
/** herdr's `row_gap`, which its config defaults to 0 and the cockpit sets to **1** in the workers half (§1): one
 *  blank row after every entry, so the two rows of one entry read as one thing. The gap is the sidebar's own
 *  ground, always: a lift covers the entry's two rows and never the blank beside them (`sidebar.rs:299-305`
 *  paints the ground over `rect`, which is the entry's rows and no more — the E44 captures show the same). The
 *  four-row box of 2026-09-17 (`airRow`) is gone on the owner's word the same day: "looks dead… it should be
 *  exactly as herdr's left pane row". */
const ROW_GAP = 1;
/** How a half lays its entries out: the blank under each, and whether it shows only whole entries. The workers half
 *  keeps herdr's gap. **The repos half has none** (the owner, 2026-12-13): its entries were cut off at the half's
 *  bottom, so it stacks them two rows apart and draws, scrolls and hit-tests in whole entries — a short half never
 *  shows a name without its branch. */
export type Half = { readonly gap: number; readonly whole: boolean };
export const REPOS_HALF: Half = { gap: 0, whole: true };
export const WORKERS_HALF: Half = { gap: ROW_GAP, whole: false };
/** What one entry costs a half: its rows, and the blank under them. */
export const pitchOf = (h: Half): number => ENTRY_ROWS + h.gap;
/** The rows of a half's `shown` that hold entries: all of them, or for a whole-entry half, the whole entries that fit. */
export const windowRowsOf = (h: Half, shown: number): number => (h.whole ? Math.floor(shown / pitchOf(h)) * pitchOf(h) : shown);
/** A blank row under each section header, before its first entry. */
const HEADER_GAP = 1;
/** The sidebar's own last column: a rule, and the drag handle that resizes it. */
const EDGE = 1;
/** The fold control's two glyphs, each pointing the way its pane goes: the sidebar folds to the left, so `«` folds
 *  it and `»` brings it back. Both wear the theme's accent, as `+ new`'s `+` does (the owner, task row 100). */
const FOLD_GLYPHS = { fold: '«', unfold: '»' } as const;
/** The diff pane's: the same icon (T15, the owner: "use the same icon we are using for left pane closing"), turned
 *  round, because that pane folds to the right — `»` folds it and `«` brings it back (the owner, 2026-10-09: "the
 *  icon closing the right pane is showing wrong direction for toggle"). */
export const RIGHT_FOLD_GLYPHS = { fold: FOLD_GLYPHS.unfold, unfold: FOLD_GLYPHS.fold } as const;
/** A row that stands for a repo rather than a worker: the pointer moves the session there. */
export const REPO_HIT = 'repo:';
/** The last stop in the repos half: ⏎ opens the folder popup, and a click does the same. */
export const ADD_HIT = 'add:';

const DEFAULT_SPLIT = 0.5;
/** Centring divides the slack between the two sides. */
const SIDES = 2;
const RULE = '─';
const CHILD = '└─';
/** What a folder says where a branch would be when there is no branch to say. A row that answered `no git` to
 *  all of them said it of a repo briefy had *just made*, because the client's own seeded row carries no branch
 *  until `repos.list` answers (§4b). `branchOf` was never the liar: a fresh `git init` names `main` from its
 *  first second. There is no word here for a folder that is gone — §P4 took its row away instead. */
const NO_BRANCH: Readonly<Record<'unborn' | 'none' | 'unknown', string>> = { unborn: 'no commits yet', none: 'no git', unknown: '' };
/** What a folder whose host failed says in place of its branch: the branch is still there, the folder's work is not. */
const HOST_FAILED = 'host failed';

/** A worker's row: the sidebar's own ground unless it is selected or focused — herdr's fall-through, in its order.
 *  A repo's is the sidebar's own whatever it is (`repoRows`). */
const groundFor = (e: { readonly selected?: boolean; readonly focused?: boolean }): Surface => {
  if (e.selected === true) return groundOf('selectionBg');
  if (e.focused === true) return groundOf('activeRowBg');
  return groundOf('sidebarBg');
};

/** `+ new`, right-aligned on the repos header where `grouped` sits on the workers one (the owner, 2026-09-23:
 *  the footer and its `menu`, which did nothing, are gone). `+` in the accent — the one thing on the sidebar
 *  that *makes* something wears it — and `new` in the quiet step. One owner: the hit test reads these columns. */
export const NEW_WORD = '+ new';

/** The repos header: the section word, and `+ new` at the right end of the same row. */
const reposHeader = (width: number): Row => {
  const label = takeCells(' repos', width);
  const room = width - label.length;
  const shown = room > NEW_WORD.length + 1;
  const b = build(groundOf('sidebarBg')).cell(bold(c(inkOf('overlay0'), label))).pad(Math.max(0, room - (shown ? NEW_WORD.length : 0)));
  return (shown ? b.put(inkOf('accent'), NEW_WORD.slice(0, 1)).put(inkOf('overlay0'), NEW_WORD.slice(1)) : b).row();
};

/** The rule between the two halves, in **`surface1`** — the one hairline on the sidebar that is meant to be seen.
 *
 *  It was `surfaceDim` for one round, because herdr's own `sidebar.rs:104` draws `surface_dim` there and the
 *  capture is normally the territory. `surfaceDim` **is** the terminal background, so the divider was there and
 *  invisible — and with it went the only thing separating two lists of names that read alike. The owner's call
 *  (§A5) reverses that reading for this one glyph: the *edge* stays invisible, the *rule* is a rule. It is the
 *  one row of the sidebar E44 masks, and it is masked as itself. */
const rule = (width: number): Row => build(groundOf('sidebarBg')).put(inkOf('surface1'), RULE.repeat(Math.max(0, width))).row();

/** `↑2 ↓1` — ahead is green and behind is red, because they are not the same news (`ui/sidebar.rs:248-267`). */
const trackedOf = (r: Repo): readonly Cell[] => {
  const ahead = (r.ahead ?? 0) > 0 ? [c(inkOf('green'), `↑${String(r.ahead)}`)] : [];
  const behind = (r.behind ?? 0) > 0 ? [c(inkOf('red'), `↓${String(r.behind)}`)] : [];
  const gap = ahead.length > 0 && behind.length > 0 ? [c('plain', ' ')] : [];
  return [...ahead, ...gap, ...behind];
};

/** A repo: the mark and the name, then the branch and how far it is from its origin. The toggle sits at the
 *  right edge of the first row when the repo has worktrees under it. */
/** A repo's second row: the branch, or `no git` where a folder has none. Every entry has text on both rows
 *  (§1, defect 3) — a second row left blank read as a half-drawn entry. */
/** The parent, after the branch and in the quiet step: `main · ~/Desktop`. It is only ever there when the name
 *  above it is shared, so the row costs the columns exactly when it has something to tell apart (§P4). */
const parentCells = (r: Repo): readonly Cell[] => (r.parent === undefined || r.parent === '' ? [] : [c(inkOf('overlay0'), ' · '), c(inkOf('overlay0'), r.parent)]);

const branchCells = (r: Repo): readonly Cell[] => {
  if (r.host === 'failed') return [c('plain', ' '.repeat(INDENT)), c(inkOf('overlay0'), HOST_FAILED), ...parentCells(r)];
  const said = r.git ?? (r.branch === '' ? 'none' : null);
  // The focused repo's branch is one step up the ramp, the way its name is — not herdr's mauve
  // (`sidebar.rs:660-672`): `plan` is the purple the cards and the help wear, and a branch is neither
  // (the owner, 2026-09-17: "not matching with the design system").
  const branch = said === null ? c(r.focused === true || r.selected === true ? inkOf('subtext0') : inkOf('overlay0'), r.branch) : c(inkOf('overlay0'), NO_BRANCH[said]);
  const tracked = trackedOf(r);
  return [c('plain', ' '.repeat(INDENT)), branch, ...parentCells(r), ...(tracked.length === 0 ? [] : [c('plain', ' '), ...tracked])];
};

/** A repo sits on the sidebar's own ground whatever it is (the owner, 2026-12-13): the one you are on is told by its
 *  bold bright name and brighter branch, never by a fill. A dragged one still rides on `raise` (`surface1` is an ink
 *  and cannot fill a cell). */
const repoRows = (r: Repo, width: number, style: 'dots' | 'symbols'): readonly Row[] => {
  const ground = r.dragged === true ? 'raise' : groundOf('sidebarBg');
  const toggle = r.group === undefined ? 0 : 1;
  const lead: Cell[] = [c('plain', ' '.repeat(INSET))];
  // The row you are on is the bright step in bold; every other repo is the quiet one, unweighted
  // (`sidebar.rs:660-672`). Its branch follows, a step behind: `subtext0` where you are, the dim step everywhere else.
  const here = r.focused === true || r.dragged === true || r.selected === true;
  const name = here ? bold(c(inkOf('text'), r.name)) : c(inkOf('subtext0'), r.name);
  const head: Cell[] = r.child === true ? [...lead, c(inkOf('overlay0'), CHILD), c('plain', ' '), markOf(r.state, style), c('plain', ' '), name] : [...lead, markOf(r.state, style), c('plain', ' '), name];
  const first = line(ground, head, Math.max(0, width - toggle));
  const second = line(ground, branchCells(r), width);
  const hit = r.path === undefined ? undefined : ({ kind: 'task', id: `${REPO_HIT}${r.path}` } as const);
  const owned = (row: Row): Row => (hit === undefined ? row : { ...row, hit });
  if (toggle === 0) return [owned(first), owned(second)];
  return [owned(build(ground).putAll(first.cells).put(inkOf('accent'), r.group === 'collapsed' ? '▸' : '▾').row()), owned(second)];
};

/** A worker: where it runs and what it is. The host is dropped before the repo when the room runs out — a field
 *  at a time, never an ellipsis standing in for one. */
/** ` · ` between a worker's fields, which is what the captures show (`alpha · 1`), not a bare space. The
 *  separator is its own quiet cell (`ui/sidebar.rs:281-287`) — only the repo carries the row's weight. */
const whereCells = (w: Worker, name: Cell): readonly Cell[] => {
  const rest = [w.repo === '' ? null : name, ...[w.host, w.tab].map((f) => (f === '' ? null : c(inkOf('overlay0'), f)))];
  const fields = w.host === '' ? rest : [c(inkOf('overlay0'), w.host), w.repo === '' ? null : name, w.tab === '' ? null : c(inkOf('overlay0'), w.tab)];
  const shown = fields.filter((cell): cell is Cell => cell !== null);
  return shown.flatMap((cell, i) => (i === 0 ? [cell] : [c(inkOf('overlay0'), ' · '), cell]));
};

/** herdr's `sidebar_status_text` (`client/shell/agent_sidebar.rs:390-398`): the four words a worker's state has.
 *  herdr offers it as a `state_text` token and its default rows do not carry one; §B9 puts it on every worker
 *  entry, right-aligned on the first row — the one place on the sidebar where a column of words lines up, so the
 *  crew reads down rather than across. `unknown` has no word: a pane with nothing recognised in it is not a
 *  state to announce, and the mark already says as much. */
/** A row waiting on the person's answer says `asks you`, the board's own words for it: `blocked` read as a fault
 *  when nothing was broken (the owner, 2026-11-11). No longer than `starting`, so the narrowest sidebar keeps the name. */
const STATE_WORD: Readonly<Record<State, string>> = { working: 'working', starting: 'starting', stopping: 'stopping', blocked: 'asks you', paused: 'paused', closed: 'closed', done: 'done', failed: 'failed', stopped: 'stopped', merged: 'merged', idle: 'idle', unknown: '' };
/** §B9's own inks: the word wears the mark's hue — herdr's `status_color`, since the owner's word of 2026-09-17
 *  — yellow for what is running, red for what is stuck, teal for what is finished, and the quiet step for what
 *  is not doing anything. It used to wear the accent for `working`, and turned orange with the bar. */
const STATE_WORD_INK: Readonly<Record<State, ChromeInk>> = { working: 'yellow', starting: 'subtext0', stopping: 'subtext0', blocked: 'red', paused: 'peach', closed: 'subtext0', done: 'teal', failed: 'red', stopped: 'subtext0', merged: 'teal', idle: 'subtext0', unknown: 'overlay0' };
/** The gap between the name and the word: §B9's "at least 2 columns from the name". */
const WORD_GAP = 2;
/** The columns **one row's own** word takes, with the gap in front of it, or null on a half too narrow to hold
 *  a name beside it — where §B9 drops the word entirely. One owner of the arithmetic (R7): `workerRows` places
 *  the word from this answer and E44 masks it from the same one, so the mask and the glyphs under it can never
 *  come to disagree.
 *
 *  It is **per row** rather than as wide as the widest word (the R20 review of pass 3). A span reserved for
 *  `stopping` and applied to every row of the half excused 190 cells of a 120x40 frame to cover one `idle`
 *  worker's six, which is also why `stopping` widening the word table read as a cost to the capture gate at
 *  all: the gate lost 19 cells for a word that is one column longer. A row is drawn in the columns its own word
 *  takes, and now so is the mask. */
const wordSpanOf = (word: string, contentWidth: number): { readonly from: number; readonly w: number } | null => {
  const from = contentWidth - word.length - WORD_GAP - BAR_COLUMN;
  return word === '' || from <= INSET + WORD_GAP ? null : { from, w: WORD_GAP + word.length };
};

/** The entries whose `row` (0 the name, 1 the detail) a half is **actually drawing**, and the row each one's
 *  name is on — the window `section` draws with, so a half that is scrolled answers for the rows it shows. */
const drawnIn = <T>(list: Windowed<T>, o: { readonly at: number; readonly shown: number; readonly from: number; readonly half: Half }, row: number): readonly { readonly e: T; readonly y: number }[] => {
  const from = firstRowOf({ count: list.length, shown: o.shown, from: o.from, half: o.half });
  const top = o.at + HEADER_ROWS, pitch = pitchOf(o.half);
  const start = Math.max(0, Math.ceil((from - row) / pitch));
  const end = Math.min(list.length, Math.ceil((from + windowRowsOf(o.half, o.shown) - row) / pitch));
  return list.slice(start, end).map((e, i) => ({ e, y: top + HEADER_GAP + (start + i) * pitch - from }));
};

/** Both halves of an expanded sidebar as drawn, repos over workers — empty for a collapsed or an absent one.
 *  One owner of the windowing (R7): the two E44 masks below are read off this and never re-derive which rows
 *  a half is showing. */
type Drawn<T> = readonly { readonly e: T; readonly y: number }[];
const drawnHalves = (v: Sidebar, rect: Rect, row: number): { readonly repos: Drawn<Repo>; readonly workers: Drawn<Worker>; readonly crew: Drawn<CrewEntry> } => {
  if (rect.w <= 0 || rect.h <= 0 || v.collapsed === true) return { repos: [], workers: [], crew: [] };
  const [reposAt, workersAt] = headerRowsAt(rect.h);
  const [reposShown, workersShown] = halfRowsAt(rect.h, v.foot);
  // The crew is windowed by its entries — the fold and a filter's empty line are entries too — and the masks
  // below read the workers among them, so a word or a lip is never looked for on the fold.
  const crew = drawnIn(crewEntries(v), { at: workersAt ?? 0, shown: workersShown, from: v.workersFrom ?? 0, half: WORKERS_HALF }, row);
  return {
    repos: drawnIn(shownRepos(v), { at: reposAt ?? 0, shown: reposShown, from: v.reposFrom ?? 0, half: REPOS_HALF }, row),
    workers: crew.flatMap(({ e, y }) => (e.kind === 'worker' ? [{ e: e.worker, y }] : [])),
    crew,
  };
};

/** Where every state word the sidebar is **actually drawing** lands, one rectangle each: what E44 excuses,
 *  since §B9 puts a word on every worker entry where herdr's own default agent rows carry none. */
const stateWordRows = (v: Sidebar, rect: Rect): readonly Rect[] =>
  drawnHalves(v, rect, 0).workers.flatMap(({ e, y }) => {
    const span = wordSpanOf(STATE_WORD[e.state], rect.w - EDGE);
    return span === null ? [] : [{ x: rect.x + span.from, y, w: span.w, h: 1 }];
  });

/** A focused or selected repo's branch, on its second row and in its own columns: what E44 excuses, since herdr inks it in
 *  mauve and ours is the step under the name (`branchCells`). The ahead count beside it, and the mark and the
 *  name above it, stay under the gate. Nothing where the row says `no git` — that word is the quiet step on
 *  both sides. */
const focusedBranchRows = (v: Sidebar, rect: Rect): readonly Rect[] =>
  drawnHalves(v, rect, 1).repos.flatMap(({ e, y }) => ((e.focused === true || e.selected === true) && e.git === undefined && e.branch !== '' ? [{ x: rect.x + INDENT, y: y + 1, w: e.branch.length, h: 1 }] : []));

/** `+ new` on the repos header, and the `menu` herdr keeps on the row above the divider, which we dropped (the
 *  owner, 2026-09-23: it did nothing). */
const footerMoveRows = (v: Sidebar, rect: Rect): readonly Rect[] => {
  if (rect.w <= 0 || rect.h <= 0 || v.collapsed === true) return [];
  const end = rect.x + rect.w - EDGE;
  const divider = (headerRowsAt(rect.h)[1] ?? 0) - DIVIDER_ROWS;
  return [{ x: end - NEW_WORD.length, y: rect.y, w: NEW_WORD.length, h: 1 }, { x: end - HERDR_MENU.length, y: rect.y + divider - 1, w: HERDR_MENU.length, h: 1 }];
};
const HERDR_MENU = 'menu';

/** The counts on the workers header, and the columns herdr's `grouped` held there, which they replace (the owner,
 *  2026-10-16); and the crew's own entries — the fold and a filter's empty line — that herdr has no row for. Each
 *  read off the arithmetic that drew it (R7). */
const crewRows = (v: Sidebar, rect: Rect): readonly Rect[] => {
  if (rect.w <= 0 || rect.h <= 0 || v.collapsed === true) return [];
  const w = rect.w - EDGE;
  const from = Math.max(0, Math.min(countSpans(w, countsOf(v), v.filter ?? null)[0]?.from ?? w, w - HERDR_MODE.length));
  const own = [0, 1].flatMap((row) => drawnHalves(v, rect, row).crew.flatMap(({ e, y }) => (e.kind === 'worker' ? [] : [{ x: rect.x, y: y + row, w, h: 1 }])));
  return [{ x: rect.x + from, y: rect.y + (headerRowsAt(rect.h)[1] ?? 0), w: w - from, h: 1 }, ...own];
};
const HERDR_MODE = 'grouped';

/** Every cell of the sidebar that is ours by the owner's word and not herdr's, one rectangle each: what E44
 *  excuses, and the one thing it reads off this module — read off the arithmetic that drew them rather than
 *  re-derived beside the comparison (R7). */
/** The lift around a focused worker (a repo has none since 2026-12-13), where the half is drawing it: the lips — the blank row above its name and the one
 *  under its detail, which herdr leaves blank — and the first column of its two rows, where the lift starts half a
 *  cell in and herdr's ground runs from column 0 (`sidebar-lift.ts`). */
const lipRows = (v: Sidebar, rect: Rect): readonly Rect[] => {
  const w = rect.w - EDGE;
  return drawnHalves(v, rect, 0).workers.filter(({ e }) => e.focused === true).flatMap(({ y }) => [...[y - 1, y + ENTRY_ROWS].map((row) => ({ x: rect.x, y: row, w, h: 1 })), { x: rect.x, y, w: 1, h: ENTRY_ROWS }]);
};

export const excusedRows = (v: Sidebar, rect: Rect): readonly Rect[] => [...stateWordRows(v, rect), ...focusedBranchRows(v, rect), ...lipRows(v, rect), ...footerMoveRows(v, rect), ...crewRows(v, rect)];

const workerRows = (w: Worker, width: number, style: 'dots' | 'symbols'): readonly Row[] => {
  const ground = groundFor(w);
  // A worker's name is bold whether or not it is the one you are on; only its step changes (`agent_sidebar.rs:326-334`).
  const name = bold(c(w.focused === true ? inkOf('text') : inkOf('subtext0'), w.name ?? w.repo));
  const hit = w.taskId === undefined ? undefined : ({ kind: 'task', id: w.taskId } as const);
  const owned = (row: Row): Row => (hit === undefined ? row : { ...row, hit });
  const word = STATE_WORD[w.state];
  // The name gives way first (§B9): the fields are cut to what is left once the word has its columns, and the
  // word is dropped entirely on a sidebar too narrow to hold a name beside it. Both rows keep the bar column clear,
  // as the header does (S166): the name is cut for it, the word, the task's number and the label's age never are.
  const span = wordSpanOf(word, width);
  const end = span === null ? width - BAR_COLUMN : span.from;
  const lead = [c('plain', ' '.repeat(INSET)), w.mark ?? markOf(w.state, style), c('plain', ' ')];
  const head = line(ground, [...lead, ...fitParts(whereCells(w, name), end - lead.reduce((n, cell) => n + cell.text.length, 0))], end);
  const first = (span === null ? build(ground).putAll(head.cells) : build(ground).putAll(head.cells).pad(WORD_GAP).put(inkOf(STATE_WORD_INK[w.state]), word)).pad(BAR_COLUMN).row();
  return [
    owned(first),
    owned(line(ground, [c('plain', ' '.repeat(INDENT)), c(inkOf('overlay0'), fitLabel(w.label, width - BAR_COLUMN - INDENT))], width)),
  ];
};

/** The blank row under an entry (`ROW_GAP`), and the one under a half's header. It is the sidebar's own ground
 *  and carries no hit: it belongs to neither entry, lifted or not. */
const gapRow = (width: number): Row => build(groundOf('sidebarBg')).pad(width).row();

/** The repos a half draws: a collapsed group's children are not rows. One owner (R7): `drawnHalves` counts
 *  entries the same way, so a mask never lands on a row nobody drew. */
const shownRepos = (v: Pick<Sidebar, 'repos'>): readonly Repo[] => v.repos.filter((r) => r.child !== true || v.repos.some((p) => p.group === 'expanded'));

/** herdr's list scrollbar is one glyph in two colours — the thumb over its own track (`shell/scroll.rs:79-100`)
 *  — where a pane's is two glyphs (`ui/scrollbar.rs:164-175`). `scroll.ts` draws the pane's; a half of the
 *  sidebar says the same measurement the sidebar's way. */
// The bar sits outside the entry's own block — herdr narrows the row to make room for it — so a focused
// entry's ground stops at the track rather than running under it.
// **Lit only while the half is scrolled** (the owner, 2026-11-11): bright as it moves, a step down as it fades,
// quiet where the half is left scrolled away, and not drawn at its top. Its column is kept either way.
const BAR_INK: Readonly<Record<Lit, 'subtext0' | 'overlay1' | 'overlay0'>> = { lit: 'subtext0', dim: 'overlay1', rest: 'overlay0' };
const barCell = (o: { readonly thumb: boolean; readonly lit: Lit | null }): Cell => {
  const ink = o.thumb && o.lit !== null ? BAR_INK[o.lit] : null;
  return { ...c(inkOf(ink ?? 'surfaceDim'), ink === null ? TRACK : THUMB), surface: groundOf('sidebarBg') };
};
/** The frames a half's mark has left of its light (`scroll.ts GLOW`), by the half's name. */
const glowOf = (v: Pick<Sidebar, 'glow'>, half: string): number | undefined => v.glow?.[half];

/** A half of the sidebar is a **list**, not a stream: it starts at the top and holds whole entries, and its bar
 *  measures entries rather than rows (`shell/scroll.rs:5-54`, `ui/scrollbar.rs:37-71`). `scroll.ts` measures a
 *  region that grows from the bottom — a pane, a transcript — and neither model fits the other: a list windowed
 *  from the live end opens on its last entry, which is not how any sidebar has ever behaved. */

/** A section, windowed and given its bar: the header's blank row, then every entry and the blank under it,
 *  scrolled by rows. The bar takes the last column and the content gives one up, so a row that fits at full
 *  width does not reflow the moment the section overflows.
 *
 *  Count the entries after hidden children have been removed, then lay out only the window and its lips. */
const section = <T>(entries: Windowed<T>, read: (entry: T) => readonly Row[], o: { readonly shown: number; readonly from: number; readonly width: number; readonly half: Half; readonly glow?: number | undefined }): readonly Row[] => {
  const blank = gapRow(o.width), pitch = pitchOf(o.half);
  const max = halfMaxOf(entries.length, o.shown, o.half);
  const kept = new Map<number, readonly Row[]>();
  const at = (i: number): readonly Row[] | undefined => {
    const entry = entries.slice(i, i + 1)[0];
    if (entry === undefined) return undefined;
    const rows = kept.get(i) ?? liftRows(read(entry));
    kept.set(i, rows);
    return rows;
  };
  const lip = { width: o.width, bar: max > 0 };
  /** The blank row between entry `i` and the next: the lip under a focused one, or over the next where that is it. */
  const gapAfter = (i: number): Row => (lifted(at(i)) ? lipRow('below', lip) : lifted(at(i + 1)) ? lipRow('above', lip) : blank);
  const lineAt = (row: number): Row => {
    const i = Math.floor(row / pitch), offset = row % pitch;
    return offset < ENTRY_ROWS ? at(i)?.[offset] ?? blank : gapAfter(i);
  };
  const from = firstRowOf({ count: entries.length, shown: o.shown, from: o.from, half: o.half });
  // The header's blank row **never scrolls** (the owner, 2026-09-24): a wheeled half slid its first row under
  // the header with no air, and that row, standing in the bar-less slot, ran one column past the rows below it.
  // A focused entry whose name is the first row shown gets the same lip as anywhere else, so every lifted block is one
  // size. Scrolled so its name is away, the header's row stays blank: a lip there would draw a top the entry has lost.
  const head = from % pitch === 0 && lifted(at(from / pitch)) ? lipRow('above', lip) : blank;
  const window = [head, ...Array.from({ length: Math.max(0, Math.min(windowRowsOf(o.half, o.shown), entries.length * pitch - from)) }, (_, i) => lineAt(from + i))];
  // The bar runs beside the half's own rows, never beside the header's blank one — herdr's starts under it —
  // and measures entries, as herdr's does, while the list under it moves by rows.
  const fits = Math.floor(o.shown / pitch);
  const most = Math.max(1, entries.length - fits);
  const body = max === 0 ? [] : listBar({ fits, max: most, from: from >= max ? most : Math.min(most, Math.round(from / pitch)), shown: o.shown });
  const barAt = (i: number): boolean | undefined => (i < HEADER_GAP ? undefined : body[i - HEADER_GAP]);
  const lit = litOf({ glow: o.glow, away: from > 0 });
  const withBar = (r: Row, i: number): Row => {
    const thumb = barAt(i);
    return thumb === undefined ? r : { ...build(r.surface).putAll(between(r.cells, 0, o.width - 1)).cell(barCell({ thumb, lit })).row(), ...(r.hit === undefined ? {} : { hit: r.hit }) };
  };
  // The row's hit rides through every rebuild: a click lands on the entry that was drawn, not on a copy.
  const inked = window.map(withBar);
  // A section holds the rows it was given whether or not it has entries to fill them, or the divider under it
  // would walk up the sidebar as workers come and go.
  const rest = Array.from({ length: Math.max(0, HEADER_GAP + o.shown - inked.length) }, (_, i) => withBar(blank, inked.length + i));
  return [...inked, ...rest];
};

/** The last column is the sidebar's own: the handle that drags it wider, and the glyph that marks it. Collapsed
 *  or not — a collapsed sidebar without it left a gap where herdr draws one (the capture diff).
 *
 *  It is drawn in `surfaceDim`, which **is** the terminal's background (§0): the column is spoken for and the
 *  glyph is invisible. It is not a decision to make twice — herdr's own edge is the same glyph in the same
 *  token, and a visible rule there is the one thing that makes a sidebar read as a panel rather than as the
 *  room. The row's own ground stops one column short of it (`cockpit.ts`), so a lifted row never paints it. */
const withEdge = (rows: readonly Row[], width: number): readonly Row[] =>
  rows.map((r) => {
    const b = build(r.surface).putAll(r.cells);
    return { ...b.pad(Math.max(0, width - b.width())).put(inkOf('surfaceDim'), '│').row(), ...(r.hit === undefined ? {} : { hit: r.hit }) };
  });

/** One row of the collapsed sidebar: the entry's number in its own half, and its state. No word fits in four
 *  columns, so the number is how you say which one you mean.
 *
 *  **No row here wears a ground** (2026-11-28, the tab strip's fault: `cockpit-tabs.ts`). Folded, the sidebar has no
 *  header, so its first entry is on the screen's top row, and every entry starts in the window's first column: a
 *  terminal that paints its padding with the edge cells' own ground carried the entry's fill up and out into it.
 *  Where you are is said in ink, as the tab with the keys says it: the number in the bright step and bold — the
 *  accent and bold for a selected one — beside the quiet numbers of the rest. */
const compactRow = (e: { readonly state: State; readonly selected?: boolean; readonly focused?: boolean } | undefined, i: number, o: { readonly width: number; readonly style: 'dots' | 'symbols' }): Row =>
  e === undefined ? build(groundOf('sidebarBg')).pad(o.width).row() : line(groundOf('sidebarBg'), [e.selected === true ? bold(c(inkOf('accent'), String(i + 1))) : e.focused === true ? bold(c(inkOf('text'), String(i + 1))) : c(inkOf('overlay0'), String(i + 1)), c('plain', ' '), markOf(e.state, o.style)], o.width);

/** Collapsed, the sidebar keeps its shape: the same two halves at the same divider, and the control at the
 *  bottom turned round. Drawing only the repos left herdr's divider, its second half and its `»` on the floor
 *  (the capture diff). */
const compactRows = (v: Sidebar, rect: Rect): readonly Row[] => {
  const style = v.style ?? 'dots';
  const o = { width: rect.w, style };
  const divider = Math.max(0, (headerRowsAt(rect.h)[1] ?? rect.h) - 1);
  const control = 1;
  // **No gap at four columns.** §1 asks for one; herdr's own collapsed sidebar has none — its two agents are on
  // consecutive rows in the `06` capture — and the capture is the territory. It is also the better screen: a
  // gap between one-glyph rows is a column of dots with holes in it, where an expanded entry's gap is what makes
  // its two rows read as one thing. One row an entry, and the number says which.
  const compact = (list: readonly { readonly state: State; readonly selected?: boolean; readonly focused?: boolean }[], height: number): readonly Row[] =>
    Array.from({ length: height }, (_, i) => compactRow(list[i], i, o));
  const top = compact(v.repos, divider);
  const rest = Math.max(0, rect.h - divider - 1 - control);
  // The crew by its entries, a worker numbered as before: the fold is `▸3` in its own row, and an empty filter's
  // line has nothing that fits four columns.
  const crew = crewEntries(v).slice(0, rest).map((e) => (e.kind === 'worker' ? compactRow(e.worker, e.index, o) : e.kind === 'fold' ? line(groundOf('sidebarBg'), foldCells(e.fold), o.width) : compactRow(undefined, 0, o)));
  const bottom = Array.from({ length: rest }, (_, i) => crew[i] ?? compactRow(undefined, i, o));
  // Centred, which is where herdr puts it in four columns — not pinned to the right as the expanded `«` is.
  return [...top, rule(rect.w), ...bottom, build(groundOf('sidebarBg')).pad(Math.max(0, Math.floor((rect.w - 1) / SIDES))).put(inkOf('accent'), FOLD_GLYPHS.unfold).row()];
};

/** Which rows carry a section header, for a caller that has to mask or hit-test them. The arithmetic lives
 *  here so nothing else has to repeat it (R7). */
const roomAt = (height: number): number => Math.max(0, height - (HEADER_ROWS + HEADER_GAP) * SIDES - DIVIDER_ROWS);

export const headerRowsAt = (height: number): readonly number[] => {
  const [top] = halfRowsAt(height);
  return [0, HEADER_ROWS + HEADER_GAP + top + DIVIDER_ROWS];
};

/** How many rows each half gets: the repos' share of the room, and everything left for the crew — less what a foot
 *  takes (`footRows`), which never moves the divider. */
export const halfRowsAt = (height: number, foot?: Sidebar['foot']): readonly [number, number] => {
  const room = roomAt(height);
  const top = Math.max(0, Math.round(room * DEFAULT_SPLIT));
  return [top, Math.max(0, room - top - footRows(foot))];
};

/** How far a half of `count` entries can scroll, in rows, when it shows `shown` of them: the wheel stops there,
 *  so a scroll past the end is not owed back before the list moves again. */
const halfMaxOf = (count: number, shown: number, half: Half): number => Math.max(0, count * pitchOf(half) - half.gap - windowRowsOf(half, shown));

/** The first row a half is actually showing, clamped exactly the way `section` clamps it. A click resolves
 *  against **the entry that was drawn**, so the hit test reads the same clamp (R7). */
export const firstRowOf = (o: { readonly count: number; readonly shown: number; readonly from: number; readonly half: Half }): number => onName(o.half, Math.max(0, Math.min(o.from, halfMaxOf(o.count, o.shown, o.half))));
/** A whole-entry half starts on an entry's name, so its window never opens on a branch with no name above it. */
const onName = (h: Half, row: number): number => (h.whole ? row - (row % pitchOf(h)) : row);

/** Both halves as the wheel sees them: how far each is scrolled at most, for the sidebar drawn `height` rows. */
export const halfMaxes = (v: Pick<Sidebar, 'repos' | 'workers' | 'foot' | 'fold' | 'filter'>, height: number): { readonly repos: number; readonly workers: number } => {
  const [repos, workers] = halfRowsAt(height, v.foot);
  return { repos: halfMaxOf(shownRepos(v).length, repos, REPOS_HALF), workers: halfMaxOf(crewEntries(v).length, workers, WORKERS_HALF) };
};

/** The sidebar, filling its rectangle: repos over workers, a divider between them, and the collapse control on
 *  the last row. Always exactly `rect.h` rows, so the caller never has to pad it. */
export const sidebarRows = (v: Sidebar, rect: Rect): readonly Row[] => {
  if (rect.w <= 0 || rect.h <= 0) return [];
  if (v.collapsed === true) return withEdge(compactRows(v, { ...rect, w: rect.w - EDGE }), rect.w - EDGE);
  const width = rect.w - EDGE;
  const style = v.style ?? 'dots';
  const room = roomAt(rect.h);
  const top = Math.max(0, Math.round(room * (v.split ?? DEFAULT_SPLIT)));
  const gap = gapRow(width);
  const repos = section(shownRepos(v), (r) => repoRows(r, width, style), { shown: top, from: v.reposFrom ?? 0, width, half: REPOS_HALF, glow: glowOf(v, 'repos') });
  const workers = section(crewEntries(v), (e) => (e.kind === 'worker' ? workerRows(e.worker, width, style) : e.kind === 'fold' ? foldRows(e.fold, width, STATE_WORD) : emptyRows(e.filter, width)), { shown: Math.max(0, room - top - footRows(v.foot)), from: v.workersFrom ?? 0, width, half: WORKERS_HALF, glow: glowOf(v, 'workers') });
  // The workers half runs to the bottom and the collapse control is written *over* its last row, which is what
  // gives its bar the same nine cells herdr's has at twenty-four rows (`agent_sidebar.rs:165-172`).
  const out: Row[] = [reposHeader(width), ...repos, rule(width), crewHeader(width, v), ...workers];
  while (out.length < rect.h) out.push(gap);
  const last = build(groundOf('sidebarBg')).putAll(v.foot === undefined ? [] : footCells(v.foot, rect.w));
  const rows = [...out.slice(0, Math.max(0, rect.h - 1)), last.pad(Math.max(0, width - 1 - last.width())).put(inkOf('accent'), FOLD_GLYPHS.fold).row()];
  return withEdge(rows, width);
};
