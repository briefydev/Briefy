// The conversation as lines (R11, R14, §4a C1, **a terminal transcript again, 2026-09-07**): every voice on the
// left margin, yours behind a `❯` and the reply `⏺ text` under it, one blank row between every block and none
// inside one. The two voices were re-sided on 2026-09-06 — yours a raised block on the right under a quiet
// `you  14:02` — and that is reversed here. A terminal transcript is a column you read downward and scroll
// through, and a chat app's sides put half of every screen on the wrong side of a pane that is already sharing
// its width. The block a line compiled to, replies as the blocks C1 draws, a front tool's call and result one
// line each, a failure the only coloured thing, and — while a turn runs — C3's working row and what you queued.
// Pure: state + width → lines.
//
// **The grammar is the reference CLI's** (the owner, 2026-09-16: "follow the font, spacing of words and lines
// what the reference CLI uses"), in our inks: your line `❯ text`, the glyph in the structure step on a ground
// one shade above the canvas and the words near-white; a tool's rows in the dim step with the count bold; the
// reply in the text step, wrapped under the glyph's column; the finished turn's `✳ 8s · 1.2k · done 11:35` dim.
// What a row *says* did not move — every fact on it is the event's (R29); how it is set did.
//
// Every row here is one of the flow map's forms (UITodo C). A row that cannot be pointed to on the Screens page
// is not drawn; that discipline is what deleted the dim-prose channel.
import type { WaitingLine } from '../core/events.js';
import type { Fault } from '../core/fault.js';
import { senderWords } from '../core/relay.js';
import { compiledRows } from './screens/turn.js';
import { wrapPlain, type Line } from './markdown.js';
import { wrapRuns } from './screens/wrap.js';
import type { Look } from './caps.js';
import { GLYPH } from '../core/glyphs.js';
import { localTime } from '../core/time.js';
import { paintRow } from './paint/paint.js';
import { titledCells, titledText } from './work-title.js';
import { c, owned, p, row, unbold, widthOf, type Cell, type Ink, type Row } from './paint/model.js';
import { duration, shortClock, waitedSaid } from './paint/units.js';
import { blocksOf, revealed } from './screens/blocks.js';
import { DENIED } from './forms.js';
import { pairHead, pairInk, runFoldOf } from './screens/pair-head.js';
import { flowStep, foldAt, foldSource, shownOf } from './screens/streamed.js';
import { calledAfter, quiet } from './screens/said-turn.js';
import { queuedOf, queueRows } from './screens/chat.js';
import { statusRowOf } from './front-row.js';
import type { LiveFact } from './screens/live-fact.js';
import { counted, GLYPHS, joined, resultRows } from './screens/parts.js';
import { liveRows, RESULT_LEAD, runsFor, type SentLine } from './live-line.js';
import { actionRows, callPlan, givenId, lookRuns, lookRunRows, type CallPlan } from './screens/call-rows.js';
import { replyRows, spoken, streamingReplyRows, withCursor, type Block, type ReplyWidth } from './screens/reply.js';
import { retryRows } from './screens/retry-row.js';
import { receiptRow } from './screens/receipt-row.js';
import { faultFoldId, faultRows } from './screens/fault-card.js';
import { TALK_AT_REST } from './screens/cockpit-dock.js';
import { linkedCells } from './links.js';
import type { Keyed, Login, Screen } from './state.js';
import { chatPictures, pictureDrawing, type PictureDrawing } from './chat-pictures.js';
import type { Chip } from './offer.js';
import { olderRows, quietRoom, stepRows, welcomeRows, type Welcome } from './screens/welcome.js';
import { cardFactRows, cardFoldId, cardPlan, cardStateOf, factText, failedState, framedCard, landedIn, peekRows, readyTasks, waitingIn, waitsFact, type Card, type Peek } from './screens/task-card.js';
import { FRAME_COLUMNS, framed } from './screens/card-frame.js';
import { compiledFacts, compiledLead, saidByBlock, saidByCard } from './screens/card-said.js';
import { newsPlan, noticeRows } from './screens/news-said.js';
import { offerRows } from './screens/offer-card.js'; import type { RedOnMerge } from './proved.js';

/** The gutter every block's words sit behind: the glyph that opened it and one space. */
const INDENT = 2;
/** The reference CLI's dim step, in our ramp: a tool's rows, the finished turn, the client's own words. */
const DIM: Ink = 't3';
/** A reveal past its three frames: the newest grapheme wears its own ink. */
const REVEAL_DONE = 3;

export type ConversationInput = {
  readonly screen: Screen;
  readonly width: number;
  readonly now: number;
  readonly turnStartedAt: number | null;
  readonly queue: readonly string[];
  /** The lines sent whose turn has not started (`live.ts Extra.sent`); none where not given. */
  readonly sent?: readonly SentLine[];
  /** The lines waiting for the conversation's turn (`live.ts Extra.waiting`); none where not given. */
  readonly waiting?: readonly WaitingLine[];
  readonly welcome: readonly Welcome[];
  /** What this terminal can show; every colour below is a role resolved against it (§12). */
  readonly look: Look;
  /** Motion is on: the working glyph orbits with the clock (C5). Off, the page's still glyph is drawn. */
  readonly alive?: boolean;
  /** The goal in flight's estimate against what its tasks have spent so far, in tokens (T19 row 6, plan §10
   *  g5): `est 64k · spent 12k` on the status row. Null, or absent, where no goal is running. */
  readonly estimate?: { readonly tokens: number; readonly spent: number } | null;
  /** The card put away with Esc or a click outside it (`ui.cardHidden`): briefy's own card, hidden, has the
   *  status row say the way back. */
  readonly cardHidden?: string | null;
};

/** What a row's task is doing right now, for the rows that carry a `live` (C4, C5); null once it has settled.
 *  The derivation is re-exported here, the way `derive.ts` re-exports `statusOf`: the client reads the
 *  conversation's live facts and the key that moves its memo from the one module it already reads rows from. */
type Live = (taskId: string) => LiveFact | null;
export { elsewhereOf, liveKeyOf, liveRowsOf, reviewingOf } from './screens/live-fact.js';

type Draw = PictureDrawing & { /** What a piece of work is called (`work-title.ts`), '' where the client holds nothing of it. */ readonly titled: (id: string) => string; readonly width: number; readonly look: Look; readonly verbose: boolean; readonly reveal: number; /** How far the streaming reply's flow has reached (task row 81, `engine/motion.ts`); none, the whole of it. */ readonly flow: Flow | null; readonly live: Live; /** A finished task's first changed lines, where the client has read them (task row 62). */ readonly peeks: (taskId: string) => Peek | null; /** Every card's facts open: a reading that is linear — the transcript, a screen reader — has no fold to press (task row 62). */ readonly open: boolean; /** The folder a `path:line` in a reply links into (T18 row 7); none, no links. */ readonly repoPath: string | undefined; /** The latest reply's chips (T19 row 2), drawn under it once it has settled. */ readonly offer: readonly Chip[]; /** The decision's option `→` stands on (`keymap-offer.ts offerOnOf`). */ readonly offerOn: number | null; /** The offer's letters run now (`offer.ts offerLettersOf`): drawn only then; undefined, once stepped on. */ readonly offerLetters: boolean | undefined; /** The offer's numbers run now; undefined, they do. */ readonly offerNumbers: boolean | undefined; /** The folds a press set (T19 row 6): `why ▸` open where the map says so. */ readonly folds: Readonly<Record<string, boolean>>; /** Whether a press has opened the front's fold of this id. */ readonly opened: (id: string) => boolean; /** Each call's answer and the calls still out (task row 100, `call-rows.ts`). */ readonly calls: CallPlan; /** The clock a call out ticks by; none, a call out draws as its row alone. */ readonly now: number | null; /** The conversation's lines: what a decision says of the task it is about (`offer-card.ts`). */ readonly lines: readonly Keyed[]; /** …and the checks its merge found red. */ readonly redOnMerge: RedOnMerge; /** Drawn inside a card's frame (`card-frame.ts`): the frame's bottom edge says the steps, so the live row's rail does not. */ readonly inFrame: boolean; /** Motion is on: a live row's star breathes and its clock runs between frames (`paint/moving.ts`). */ readonly alive: boolean; /** A finished task that waits on no merge of its own: its card says done, never ready to merge. Undefined, none. */ readonly elsewhere: ((taskId: string) => boolean) | undefined; /** A finished task whose review is still out: its card says in review, never ready to merge. Undefined, none. */ readonly reviewing: ((taskId: string) => boolean) | undefined; /** The rows of conversation the dock shows at rest (`cockpit-dock.ts talkRowsAt`): an answer longer says how long it is. Undefined, the dock as it opens. */ readonly room: number | undefined };

/** Your turn, the way a terminal shows one (the owner, 2026-09-07): the prompt glyph, then the words, on the
 *  left margin like everything else, wrapped under the words. No block, no side and no clock — a transcript is
 *  read down a column, and the time each line was typed is not what anyone is reading it for.
 *
 *  **Set as the reference CLI sets it** (the owner, 2026-09-16): the `❯` in the structure step, the words in
 *  the bright step but not bold, and the whole row on a ground one shade above the canvas — `raise`, which is
 *  what a band is in this system — so your line is the one thing on the transcript with a ground under it, and
 *  the eye finds each turn by it. The glyph is the composer's own, so what you typed reads as what you typed. */
const CARET = `${GLYPHS.prompt} `;

/** One row of your line: every cell wears the ground, and the row is padded to the width so the band reaches
 *  the pane's own air rather than stopping at the last word. */
const youRow = (lead: Cell, text: string, width: number): Row => {
  const cells = [lead, unbold(c('t1', text))].map((cell) => ({ ...cell, surface: 'raise' as const }));
  const used = cells.reduce((n, cell) => n + widthOf(cell.text), 0);
  return row('base', [...cells, { ...p(' '.repeat(Math.max(0, width - used))), surface: 'raise' }]);
};

/** Your line opens on the caret. Another sender's is set the same way on a quieter mark, with where it came from under
 *  it: never drawn as the owner's own, and never walked by `^P` as one. */
const SENT = '› ';
const youRows = (l: { readonly text: string; readonly from?: string }, d: Draw): Row[] => {
  const lead = c(l.from === undefined ? 't4' : DIM, l.from === undefined ? CARET : SENT);
  const words = wrapPlain(l.text, Math.max(1, d.width - INDENT)).map((t, i) => youRow(i === 0 ? lead : c('plain', ' '.repeat(INDENT)), t, d.width));
  return l.from === undefined ? words : [...words, youRow(c(DIM, `  sent from ${senderWords(l.from)}`.slice(0, d.width)), '', d.width)];
};

/** The row that opens your turn — what a click on the transcript jumps between, and what `^P` walks. It is the
 *  prompt glyph at the left margin, which is what the eye already finds when it scans a terminal. */
export const isYouLine = (l: Line): boolean => l[0]?.text === CARET;

/** A failure is the one thing on the transcript drawn on glass (task row 117): what failed, why, and what to do now
 *  (`screens/fault-card.ts`) — the one red mark on the screen is its `✕`. What runs past its rows folds behind `+N ▸`,
 *  opened by a press keyed by the line's own `seq` in the front's folds (design 286, slice 3); a linear reading — the
 *  transcript, a screen reader — draws it whole. A failed task's card keeps its `#7` a press on the task. */
const failedRows = (text: string, o: { readonly seq: number; readonly task?: string; readonly fault?: Fault }, d: Draw): Row[] => [...faultRows(text, d.width, { id: faultFoldId(o.seq), open: d.open || d.folds[`${FRONT}:${faultFoldId(o.seq)}`] === true, ...(o.task === undefined ? {} : { task: o.task }), ...(o.fault === undefined ? {} : { fault: o.fault }) })];

/** A failed call's row is the one in the fail ink — the same rule a pair follows: red only where the fact is a failure. */
const resultRow = (l: { readonly fact: string; readonly ms: number; readonly failed?: true }, d: Draw): readonly Row[] => resultRows(counted(l.fact, l.failed === true ? 'fail' : DIM), [c(DIM, duration(l.ms))], d.width);

/** A call and its second row (task row 100): its answer, wherever that landed, else — while it is out — what it is on
 *  and its clock; an answer drawn under its call draws nothing where it stands. */
const callRows = (l: Extract<Keyed, { kind: 'call' }>, d: Draw): Row[] =>
  [...actionRows(l, { answer: d.calls.answers.get(l.seq), out: d.calls.out.has(l.seq), asking: d.calls.asking.has(l.callId), now: d.now, width: d.width, alive: d.alive, open: givenOpen(l, d) })];

/** What a call was given, open under its row as a press set it — keyed `front:given:<line>` — or in a linear reading. */
const givenOpen = (l: Extract<Keyed, { kind: 'call' }>, d: Draw): boolean => d.open || d.folds[`${FRONT}:${givenId(l)}`] === true;

/** A run of look-ups as its one line, folded or opened as a press set it — keyed `front:look:<first call>`. */
const lookedRows = (run: readonly Extract<Keyed, { kind: 'call' }>[], d: Draw): Row[] => {
  const id = `look:${run[0]?.callId ?? ''}`;
  return [...lookRunRows(run, { plan: d.calls, now: d.now, width: d.width, open: d.open || d.folds[`${FRONT}:${id}`] === true, id, alive: d.alive, given: (l) => givenOpen(l, d) }), ...run.flatMap((l) => chatPictures(l.seq, d, FRONT))];
};

const turnBefore = (lines: readonly Keyed[], n: number): Keyed | undefined => lines.slice(0, n).findLast((l) => l.kind === 'you');

type Compiled = Extract<Keyed, { kind: 'compiled' }>;

/** ` ╰  #12 started` — the spine closes on the fact that the work began; bare while the row still waits. */
const closeRow = (l: Compiled): Row => row('base', [p(' '), c('t4', GLYPHS.turnClose), ...(l.started ? [p('  '), c('t2', `#${l.taskId}`), p(' '), c('t3', 'started')] : [])]);

/** The S1 block, from the daemon's own event. The task as filed is shown only when it is not the line as typed —
 *  otherwise it is the words on the spine above it, already read. */
const compiledBlock = (l: Compiled, prev: Keyed | undefined, width: number): Row[] => {
  const rewritten = prev?.kind === 'you' && prev.text.trim() !== l.task.trim();
  const block = compiledRows({ id: l.taskId, mode: l.mode, limits: l.constraints, doneWhen: l.doneWhen, ...(rewritten ? { task: l.task } : {}) }, width);
  return [...block, closeRow(l)];
};

/** A lifecycle fact in C2's grammar: red on the dot only when something failed. The transcript's longer form
 *  (`why`, a vendor's own exit text) never reaches the room. */
type Pair = Extract<Keyed, { kind: 'pair' }>;

/** A settled pair: the head with its fact, the `⎿` result where there is one or keys to offer, and each later line
 *  of the result — a finish's questions (`forms.ts finished`) — a row of its own under the words, wrapped, never cut. */
const settledRows = (l: Pair, d: Draw, fact: string): Row[] => {
  const [first = '', ...later] = titledText(l.result, d.titled).text.split('\n');
  const said = [first, d.verbose ? (l.why ?? '') : ''].filter((part) => part !== '').join(' — ');
  return said === '' && l.right === '' ? [...pairHead(l, d, fact)] : [...pairHead(l, d, fact), ...resultRows(counted(said, pairInk(l)), l.right === '' ? [] : [c(DIM, l.right)], d.width), ...later.flatMap((line) => wrapPlain(line, Math.max(1, d.width - RESULT_LEAD)).map((t) => row('base', [p(' '.repeat(RESULT_LEAD)), ...counted(t, pairInk(l))])))];
};

/** A pair whose task is running: a review reads the diff with its own clock in the fact column until the
 *  verdict replaces the row (C5); a task's row carries the ticking `⎿` line under it (C4). A task that failed is its
 *  failure's glass card, in the words the corner says it in (design 286, slice 3) — never a row cut to fit. */
const pairRows = (l: Pair, d: Draw): Row[] => {
  if (failedState(l)) return failedRows(l.why, l, d);
  const fact = l.live === undefined ? null : d.live(l.live.taskId);
  if (fact === null) return settledRows(l, d, l.fact);
  if (l.live?.says !== 'reading') return [...pairHead(l, d, l.fact), ...liveRows(fact, d)];
  runsFor(fact, d);
  return settledRows(l, d, `reading the diff · ${fact.elapsed}`);
};

/** `# kept: never use --no-verify` — memory stays quiet and wraps under its own words. */
const memoRows = (text: string, d: Draw): Row[] => wrapPlain(text, Math.max(1, d.width - INDENT)).map((t, i) => row('base', [i === 0 ? c('t4', '# ') : p(' '.repeat(INDENT)), c(DIM, t)]));

/** The client's own words, at the words' column and in the dim step: the reference CLI's summary line —
 *  `  Listed 1 directory` — is the shape a sentence of ours takes, and its count is bold the same way. */
/** A turn of the chat's own answers a line that is the model's alone: an empty note, and nothing to draw. */
const noteRows = (text: string, d: Draw): Row[] => text === '' ? [] : wrapPlain(text, d.width - INDENT).map((t) => row('base', [p(' '.repeat(INDENT)), ...counted(t, DIM)]));

/** `✳ 8s · done 11:35` — the turn's end, in the dim step: the glyph that turned while it worked, still, and the
 *  working row's clock settled under the answer, in the place the working row stood (the reference CLI's own last
 *  line, `✻ Cooked for 3s · done 9:04 AM` on 2.1.292). No token count (task row 81): `16k` under a one-line answer is
 *  a meter nobody asked to read, and the bar keeps the thread's gauge. */
/** **A quick turn ends without a line of its own** (the owner's glass chat, 2026-10-14: one question and its answer took
 *  four rows, the time under it two of them). Its answer is the end; a turn that took ten seconds or more still says how
 *  long, because that is when the time is worth reading. */
const TURN_SAID_MS = 10_000;
// The design, 2026-10-22: the reference CLI's own words for it, `✻ Worked for 9s · done 2:41pm`.
/** The finished turn's line opens with these words, the reference CLI's own: what the reader says as finished. */
export const WORKED = '✻ Worked for ';
/** **Who answered, under every reply a model served**: a chat that moved from a local model to a paid one said so only
 *  in the bar. Named once, on the end row where it fits, else on a quiet row of its own, as a quick turn's is. */
export const ANSWERED = 'answered by ';
/** The time a card waited on you is said apart, never as work (`Line ended.waited`). */
const endedRows = (l: Extract<Keyed, { kind: 'ended' }>, d: Draw): Row[] => {
  const by = l.model === undefined ? null : `${ANSWERED}${l.model}`, worked = l.ms + (l.waited ?? 0) < TURN_SAID_MS ? null : `${WORKED}${shortClock(l.ms)}${waitedSaid(l.waited)} · done ${localTime(l.at)}`;
  if (worked !== null && by !== null && widthOf(`${worked} · ${by}`) <= d.width) return [row('base', [c(DIM, `${worked} · ${by}`)])];
  return [...(worked === null ? [] : [row('base', [c(DIM, worked)])]), ...(by === null ? [] : noteRows(by, d))];
};

/** The streaming reply's flow: the reply it is for, by its line's `seq`, and how many characters of it are drawn. */
type Flow = { readonly key: number; readonly shown: number };

/** A reply: settled, one parse; streaming, the settled blocks and the tail apart (`streamedBlocks`, A1) — with
 *  the blank row between two blocks where the finished parse will put one, and none where the tail continues
 *  the block above it, so settling changes nothing but the cursor (A2). The `⏺` goes on the first row of the
 *  whole reply, once: `spoken` over the joined rows, never over the tail's own. While it streams, what is drawn is as
 *  far as the flow has reached, in whole words (`shownOf`, task row 81), folded where the finished reply will fold. */
const replySaid = (l: { readonly turnId: string; readonly text: string; readonly done: boolean; readonly seq: number; readonly memory?: true }, d: Draw, o: Around): Row[] => {
  const w = { prose: d.width, full: d.width };
  // **A reply is drawn as written** (the owner's pick, 2026-12-12): its `#3` stays `#3`, a press on it still opens that
  // task (`taskLinked`), and no line of it is dropped for repeating a filing its card says. Briefy adds facts beside the
  // words — the card, the press — and never rewrites them.
  // A reply a later line stands under — a tool's row after the words that led to it — is written: no cursor, no word
  // held back, though its turn runs on.
  if (l.done || o.last !== true) return writtenRows(l, d, { ...o, w });
  const shown = shownOf(l.text, reachOf(l, d.flow));
  if (shown.trim() === '') return [];
  const whole = blocksOf(foldSource(shown));
  const folded = foldRows(l.turnId, whole, d, { w, at: foldAt(whole), cursor: true });
  return linkedRows(spoken(folded ?? streamingReplyRows(shown, w, d.reveal)), d);
};

/** A written reply: its shape, and under the latest one how long it is and the next move — or, where it led into a tool
 *  call, the tool rows' quiet ink (`said-turn.ts`). */
const writtenRows = (l: { readonly turnId: string; readonly text: string; readonly done: boolean }, d: Draw, o: Around & { readonly w: ReplyWidth }): Row[] => {
  const rows = l.text.trim() === '' ? [] : shapedRows(l, d, o.w);
  if (o.preamble === true) return linkedRows(quiet(spoken(rows)), d);
  return [...linkedRows(spoken(rows), d), ...(o.latest && l.done && rows.length > 0 ? [...lengthRows(rows.length, d.room), ...chipRows(d)] : [])];
};

/** How far the flow has reached into a streaming reply: all of it where nothing flows (motion off), and a reply the
 *  flow has not reached yet in its first frame, which the flow's next one starts from. */
const reachOf = (l: { readonly text: string; readonly seq: number }, flow: Flow | null): number => {
  if (flow === null) return l.text.length;
  return flow.key === l.seq ? flow.shown : flowStep(0, l.text.length);
};


/** News Briefy said itself: keep every word and wrap each notice to the current pane.
 *
 *  **A notice reads at a glance** (the design, 2026-10-22): its mark in the ink of what happened — `✓` landed, `✕`
 *  failed, `◉` waits on you — the task id in the accent a link wears, the words, and the next command dim after them,
 *  `✓ #1438 done — …   /merge 1438`. Inline, never pushed to the right edge (E76 B8). */
const newsRows = (text: string, d: Draw, around: Around): Row[] => [
  ...linkedRows(text.split('\n').filter((line) => line.trim() !== '').flatMap((line) => noticeRows(line, { width: d.width, indent: INDENT, dim: DIM, titled: d.titled })), d),
  ...(around.latest ? chipRows(d) : []),
];

/** How long the answer is, when it is longer than the dock shows at the size it opens at (T62 row 3): one dim
 *  row under the latest reply. `/models` and `/status` answer twelve to twenty lines into six, and every row
 *  above the last six was off the top of the screen with nothing saying so — the developer drive of 2026-09-21
 *  read the tail of an answer with no way to know it was a tail.
 *
 *  **The rows it draws**, which is what you would have to scroll through: an answer folded behind `why ▸` is
 *  two rows and says nothing, because the fold already says where the rest of it is. */
const lengthRows = (lines: number, room: number | undefined): readonly Row[] =>
  lines <= (room ?? TALK_AT_REST) ? [] : [row('base', [p(' '.repeat(INDENT)), c('t4', `${String(lines)} lines — scroll up for the start`)])];

/** A settled reply in the answer shape (T19 row 6, D12): its first paragraph or table, then `why ▸` where more
 *  follows — the rest of the reply, opened by a press on that row or Enter with the pointer on it, keyed in the
 *  same map a worker's call folds keep (`callFolds`, `front:why:<turn>`), and drawn under it while open. */
const shapedRows = (l: { readonly turnId: string; readonly text: string }, d: Draw, w: ReplyWidth): readonly Row[] => {
  const blocks = blocksOf(l.text);
  return foldRows(l.turnId, blocks, d, { w, at: foldAt(blocks), cursor: false }) ?? replyRows(blocks, w);
};

/** The reply folded at `at`: its head, `why ▸`, and the rest under it while the fold is open — the same rows while it
 *  streams (the cursor on the rest's end) as once it is done, so its end takes nothing back (task row 81). Null where
 *  it folds nothing. */
const foldRows = (turnId: string, blocks: readonly Block[], d: Draw, o: { readonly w: ReplyWidth; readonly at: number | null; readonly cursor: boolean }): readonly Row[] | null => {
  if (o.at === null) return null;
  const open = d.folds[whyKey(turnId)] === true;
  const rest = blocks.slice(o.at);
  const later = o.cursor ? withCursor(replyRows(revealed(rest, d.reveal), o.w)) : replyRows(rest, o.w);
  return [...replyRows(blocks.slice(0, o.at), o.w), whyRow(turnId, { open }), ...(open ? [blank(), ...later] : [])];
};

/** `  why ▸` — the row the rest of the answer is behind; `▾` while it is open. Its hit is a call's, with the
 *  turn for its id, so the press that folds a worker's call folds this (`pointing.ts foldCall`, R7). */
const whyRow = (turnId: string, o: { readonly open: boolean }): Row => owned(row('base', [p(' '.repeat(INDENT)), c('t3', 'why'), p(' '), c('t3', o.open ? GLYPHS.open : GLYPHS.fold)]), { kind: 'call', id: whyId(turnId), open: o.open });

const whyId = (turnId: string): string => `why:${turnId}`;
/** The fold's key in `callFolds`, as `foldCall` writes it: the subject, a colon, the hit's id — the front's,
 *  never a task's, since task ids are digits and `front` is not one. */
const whyKey = (turnId: string): string => `${FRONT}:${whyId(turnId)}`;
/** The dock's subject in the fold map (T19 rows 6–7): the front, which no task id can be. */
export const FRONT = 'front';

/** The next move, under the reply it ends (T19 row 2): a decision where the offer asks one — `Merge #12 into main?`,
 *  its options numbered with their keys — else its chips in a row (`offer-card.ts`, the design of 2026-10-22). None when
 *  there is nothing to offer. */
const chipRows = (d: Draw): Row[] => [...offerRows(d.offer, { width: d.width, peeks: d.peeks, lines: d.lines, redOnMerge: d.redOnMerge, on: d.offerOn, letters: d.offerLetters, numbers: d.offerNumbers })];

/** Every `path:line` in a reply a link to the file (T18 row 7), where the folder is known — and every row that
 *  names a task (`#12`) a press on that id, which selects it (T19 row 7): the same hit a crew row carries, so
 *  the sidebar and the reply agree on what a task id does. A row already owned — a code block's caption, the
 *  `why` fold — keeps its own. */
const linkedRows = (rows: readonly Row[], d: Pick<Draw, 'repoPath'>): Row[] => rows.map((r) => taskLinked(d.repoPath === undefined ? r : { ...r, cells: linkedCells(r.cells, d.repoPath) }));

/** **A reply's ids are its presses** (T19 row 7): the first `#12` or `g125` a row says, as written, selects that work. A
 *  reply is never retitled (the owner's pick, 2026-12-12): the work's title is the card's and the board's to say. */
const taskLinked = (r: Row): Row => {
  const said = titledCells(r.cells, (): string => '', { rendered: true });
  return r.hit !== undefined || said.first === null ? r : owned({ ...r, cells: said.cells }, { kind: 'task', id: said.first.id, span: { from: said.first.from, to: said.first.to } });
};

/** The rows of a line about the work — the block a line compiled to, a task's pair, a memo, the turn's end. */
type Fact = Extract<Keyed, { kind: 'compiled' | 'pair' | 'memo' | 'ended' | 'step' }>;
const FACTS: ReadonlySet<Keyed['kind']> = new Set(['compiled', 'pair', 'memo', 'ended', 'step']);
const isFact = (l: Keyed): l is Fact => FACTS.has(l.kind);

const factRows = (l: Fact, around: { readonly prev: Keyed | undefined }, d: Draw): Row[] => {
  switch (l.kind) {
    case 'compiled':
      return compiledBlock(l, around.prev, d.width);
    case 'pair':
      return pairRows(l, d);
    case 'memo':
      return memoRows(l.text, d);
    case 'ended':
      return [...endedRows(l, d), ...(l.receipt === undefined ? [] : [receiptRow(l.receipt, d.width)])];
    case 'step':
      return [...stepRows(l, d.width)];
  }
};

/** The rows of a line one of the two voices said, or the client's own words. */
const saidRows = (l: Exclude<Keyed, Fact>, around: Around, d: Draw): Row[] => {
  switch (l.kind) {
    case 'you':
      return [...youRows(l, d), ...chatPictures(l.seq, d, FRONT)];
    case 'reply':
      return around.brief === true ? newsRows(l.text, d, around) : replySaid(l, d, around);
    case 'call':
      return [...callRows(l, d), ...chatPictures(l.seq, d, FRONT)];
    case 'result':
      return d.calls.callOf.has(l.seq) ? [] : [...resultRow(l, d)];
    case 'note':
      return noteRows(l.news === undefined ? l.text : l.text.replace(NEWS_PREFIX, ''), d);
    case 'failed':
      return failedRows(l.text, l, d);
  }
};


/** The wire's mark on the daemon's news (`harness/front-state.ts EVENT_PREFIX`): a note of news drawn alone — its
 *  turn failed before it answered — says the news, not the mark. */
const NEWS_PREFIX = /^event: /u;

/** What a review fact is reading while it reads: its clock, as the pair's own fact column showed it (C5). */
const readingOf = (f: Keyed | undefined, d: Draw): string | null => {
  if (f?.kind !== 'pair' || f.live?.says !== 'reading') return null;
  const fact = d.live(f.live.taskId);
  if (fact === null) return null;
  runsFor(fact, d);
  return `reading the diff · ${fact.elapsed}`;
};

/** **One task, one card** (task row 62, `screens/task-card.ts`): the state row as the pair always drew it, the task's
 *  other facts one dim row each under it, a finished task's first changed lines while it waits on a merge, and the
 *  chips of the news answer it took the place of. */
const cardRows = (lines: readonly Keyed[], card: Card, d: Draw, o: { readonly ready: boolean; readonly chips: boolean }): Row[] => {
  const head = lines[card.head];
  const chips = o.chips ? chipRows(d) : [];
  const landed = landedIn(lines, card);
  // Framed in the room (`card-frame.ts`); a linear reading — the transcript, a screen reader — keeps the bare rows, and a
  // failed task's glass card is its own frame.
  if (d.open || !framedCard(lines, card) || failedState(head)) return [...cardBody(lines, card, d, { ready: o.ready, landed }), ...chips];
  const inner: Draw = { ...d, width: Math.max(1, d.width - FRAME_COLUMNS), inFrame: true };
  const live = head?.kind === 'pair' && head.live !== undefined ? d.live(head.live.taskId) : null;
  return [...framed(cardBody(lines, card, inner, { ready: o.ready, landed }), d.width, cardStateOf(head, { landed, live, waiting: waitingIn(lines, card), elsewhere: d.elsewhere?.(card.task) === true, reviewing: d.reviewing?.(card.task) === true })), ...chips];
};

/** A card's own rows at the width it is given: its state row — or its task as it compiled, before it has one — its facts,
 *  the compiled block's first as the oldest, and a finished task's first changed lines. */
const cardBody = (lines: readonly Keyed[], card: Card, d: Draw, o: { readonly ready: boolean; readonly landed: boolean }): Row[] => {
  const head = lines[card.head];
  const compiled = card.compiled === null ? undefined : lines[card.compiled];
  const said = card.facts.flatMap((i) => {
    const f = lines[i];
    return f?.kind === 'pair' && !waitsFact(f) ? [{ text: factText(f, card.task, readingOf(f, d)), ink: f.ink, ...(f.run === undefined ? {} : { run: { text: `${DENIED}${f.run.trim()}`, said: f.result, fold: runFoldOf(f, d) } }) }] : [];
  });
  const peek = o.ready ? d.peeks(card.task) : null;
  return [
    ...(head?.kind === 'pair' ? pairRows(o.landed ? { ...head, right: '' } : head, d) : compiledLead(card, compiled, d.width)),
    ...cardFactRows([...(compiled?.kind === 'compiled' ? compiledFacts(compiled) : []), ...said], { task: card.task, open: d.open || d.folds[`${FRONT}:${cardFoldId(card.task)}`] === true, width: d.width }),
    ...(peek === null ? [] : peekRows(peek, d.width)),
  ];
};

/** The rows line `n` draws, or null where it draws nothing where it stands: a card's other facts, and the news its
 *  card already says (task row 62). A card is drawn at the line its task first appeared on. */
const linesDrawn = (lines: readonly Keyed[], d: Draw): { readonly rowsAt: (n: number) => Row[] | null; readonly isCard: (n: number) => boolean } => {
  const latest = lines.findLastIndex((l) => l.kind === 'reply');
  const runs = lookRuns(lines);
  const cards = cardPlan(lines);
  const news = newsPlan(lines, cards);
  const ready = new Set(readyTasks(lines));
  const carded = new Set([...cards.at.values()].map((card) => card.task));
  // The card that took the latest answer's place offers its chips (`news-said.ts`).
  const offered = news.into.get(latest) ?? null;
  // A call its card says, or one inside a run of look-ups the run's first line says, draws nothing where it stands.
  const unsaid = (l: Keyed): boolean => l.kind === 'call' && (saidByCard(l, d.calls, carded) || runs.inside.has(l.seq));
  const rowsAt = (n: number): Row[] | null => {
    const l = lines[n];
    if (l === undefined || cards.folded.has(n) || news.hidden.has(n)) return null;
    if (unsaid(l)) return null;
    const run = runs.at.get(n);
    if (run !== undefined) return lookedRows(run, d);
    const card = cards.at.get(n);
    const reply = l.kind === 'reply' ? { last: n === lines.length - 1, preamble: calledAfter(lines, n) } : {};
    return card === undefined ? rowsOf(l, { prev: turnBefore(lines, n), latest: n === latest, brief: news.brief.has(n), ...reply }, d) : cardRows(lines, card, d, { ready: ready.has(card.task), chips: offered === card.task });
  };
  return { rowsAt, isCard: (n) => cards.at.has(n) };
};

/** Where a line stands: the turn before it, and whether it is the latest reply — the one that offers (T19 row 2). */
type Around = { readonly prev: Keyed | undefined; readonly latest: boolean; /** A free answer of news (`news-said.ts`): a notice a line. */ readonly brief?: boolean; /** The conversation's newest line: a reply only there is still being written. */ readonly last?: boolean; /** The reply led into a tool call after it (`said-turn.ts`, task row 81). */ readonly preamble?: boolean };

const rowsOf = (l: Keyed, around: Around, d: Draw): Row[] => (isFact(l) ? factRows(l, around, d) : saidRows(l, around, d));

/** Whether a line **continues the block above it** rather than opening one of its own. Two do: a result is its
 *  call's second row, and the block a line compiled to hangs off that line's spine. Everything else — your line,
 *  the reply, each tool call, each task line, a card's answer, a goal's line, the turn's end — is a block.
 *
 *  This and `joined` are the one owner of vertical rhythm (R7): **one blank row between blocks, none inside
 *  one** — the reference CLI's own spacing of lines, which the owner asked for by name (2026-09-16). It was one
 *  blank row between *turns*, and a turn's tool rows, its answer and the task lines under it ran together as one
 *  grey column. Rows are appended per event by independent emitters, so without this rule in one place the
 *  spacing exists only in the picture. */
const continues = (l: Keyed, prev: Keyed | undefined): boolean => prev !== undefined && (l.kind === 'result' || (l.kind === 'compiled' && prev.kind === 'you'));

/** The conversation as **blocks** — each a run of rows that belongs together — before the blank rows are laid
 *  between them. Exported for the gate that asserts the rhythm (E76's B7): a gate that found blocks by looking
 *  for blank rows would be asserting the blank rows it was sent to check, so it reads this instead. */
export type TranscriptOptions = { readonly look: Look; /** How this terminal draws pictures; none, their size is said. */ readonly images?: PictureDrawing['images']; /** What each piece of work is called (`work-title.ts titleOf`); none, the id as said. */ readonly titled?: (id: string) => string; readonly verbose?: boolean; /** The streaming reply's flow (task row 81); absent, every reply draws whole. */ readonly flow?: Flow | null; /** Every card open (task row 62): the transcript and the reader, which have no fold to press. */ readonly open?: boolean; /** A finished task's first changed lines (task row 62); absent, no card peeks. */ readonly peeks?: Readonly<Record<string, Peek>>; readonly reveal?: number; /** What each live row's task is doing now; absent, every live row draws as settled. */ readonly live?: Live; /** The folder a `path:line` in a reply links into (T18 row 7). */ readonly repoPath?: string; /** The chips under the latest reply (T19 row 2, `offer.ts`); absent, none. */ readonly offer?: readonly Chip[]; /** The decision's option `→` stands on; absent, the first. */ readonly offerOn?: number | null; /** The offer's letters run now (`offer.ts offerLettersOf`); absent, once stepped on. */ readonly offerLetters?: boolean; /** The offer's numbers run now (`keymap-offer.ts offerShown`); absent, they do. */ readonly offerNumbers?: boolean; /** The folds a press set (T19 row 6): `ui.callFolds`; absent, every `why` is shut. */ readonly folds?: Readonly<Record<string, boolean>>; /** The clock a call out ticks by (task row 100); absent, a call out is its row alone. */ readonly now?: number; /** Motion is on: live rows move between frames; absent, they stand still. */ readonly alive?: boolean; /** A task that, finished, waits on no merge of its own (`board-waits.ts landsElsewhere`: a plan, a review, a goal's task); absent, none. */ readonly elsewhere?: (taskId: string) => boolean; /** A finished task whose review is still out (`board-waits.ts reviewOut`); absent, none. */ readonly reviewing?: (taskId: string) => boolean; /** The rows of conversation the dock shows at rest; absent, the dock as it opens (`TALK_AT_REST`). */ readonly room?: number };

/** The options as one drawing: every default in one place, so the block walk below stays a walk. */
const drawOf = (width: number, o: TranscriptOptions, screen: ConversationInput['screen']): Draw => ({ titled: o.titled ?? ((): string => ''), width, look: o.look, verbose: o.verbose === true, reveal: o.reveal ?? REVEAL_DONE, flow: o.flow ?? null, live: o.live ?? ((): null => null), peeks: (id) => o.peeks?.[id] ?? null, open: o.open === true || o.verbose === true, repoPath: o.repoPath, offer: o.offer ?? [], offerOn: o.offerOn ?? null, offerLetters: o.offerLetters, offerNumbers: o.offerNumbers, folds: o.folds ?? {}, opened: (id) => o.folds?.[`${FRONT}:${id}`] === true, ...pictureDrawing(screen, o.images), calls: saidByBlock(callPlan(screen), screen.lines), now: o.now ?? null, lines: screen.lines, redOnMerge: screen.redOnMerge, inFrame: false, alive: o.alive === true, elsewhere: o.elsewhere, reviewing: o.reviewing, room: o.room });

export const transcriptBlocks = (screen: ConversationInput['screen'], width: number, welcome: readonly Welcome[], o: TranscriptOptions): readonly (readonly Row[])[] => {
  const d = drawOf(width, o, screen);
  // The welcome stands until something is said in the room: a note alone — the model a first run kept, a reader
  // mode — goes under it, never over it. A note used to count as the room's first line, so the welcome a first
  // run most needs was the one it never saw (task row 54).
  const quiet = quietRoom(screen.lines);
  const out: Row[][] = [...(screen.older === true ? [[...olderRows()]] : []), ...(quiet && welcome.length > 0 ? [[...welcomeRows(welcome, width)]] : [])];
  const { rowsAt, isCard } = linesDrawn(screen.lines, d);
  for (const [n, l] of screen.lines.entries()) {
    const rows = rowsAt(n);
    // A line that draws nothing yet — a reply before its first whole word (task row 81) — is no block: a blank row
    // and an empty `⏺` stood for it a frame before its words came.
    if (rows === null || rows.length === 0) continue;
    const last = out.at(-1);
    // A card is a block of its own, even drawn where the compiled block that hung off your line stood.
    if (last !== undefined && continues(l, screen.lines[n - 1]) && !isCard(n)) last.push(...rows);
    else out.push([...rows]);
  }
  return out;
};

/** The expensive half: every line of the conversation wrapped to this width, one blank row between blocks. It
 *  depends on the transcript and the width and on nothing else — which is what lets the caller keep it across
 *  the 250 ms clock instead of re-wrapping four hundred lines four times a second (§13, complaint 1). `verbose`
 *  is the transcript screen's: it shows what the room keeps quiet. */
export const transcriptRows = (screen: ConversationInput['screen'], width: number, welcome: readonly Welcome[], o: TranscriptOptions): readonly Row[] =>
  joined(transcriptBlocks(screen, width, welcome, o));

/** The same rows, painted: what the room draws. The floor takes the rows themselves — its live pane is a region,
 *  and a region is laid out in cells before anything is painted (M17 17.3). */
export const transcriptLines = (screen: ConversationInput['screen'], width: number, welcome: readonly Welcome[], o: TranscriptOptions): readonly Line[] =>
  transcriptRows(screen, width, welcome, o).map((r) => paintRow(r, o.look));


/** The login card's band reaches the full width; long explanations wrap under its four-column gutter. */
const band = (cells: readonly Cell[], width: number, indent: number = LOGIN_GUTTER): readonly Row[] =>
  wrapRuns(cells, Math.max(1, width - indent)).map((line) => row('warn', [p(' '.repeat(indent)), ...line, p(' '.repeat(Math.max(0, width - indent - line.reduce((n, x) => n + widthOf(x.text), 0))))]));

const LOGIN_GUTTER = 4;

/** What the card says: a login that lapsed, or a key of yours the vendor refused — which no sign-in mends (2026-10-14). */
const loginWords = (l: Login): { readonly title: string; readonly why: string; readonly act: string; readonly how: string } => {
  if (l.key !== undefined) return { title: 'API key refused', why: `your ${l.key.name} was refused — your line did not reach it`, act: 'paste a new key', how: `runs /key ${l.key.word} here, then send your line again` };
  const how = l.signIn === null ? 'sign in with its CLI, then /use it again' : `runs \`${[l.signIn.command, ...l.signIn.args].join(' ')}\` here, then ${l.model} answers again`;
  // Not "has expired" (outside test, 2026-12-11): it comes on a pick too, for a CLI that was never signed in.
  return { title: 'sign in needed', why: `${l.model} is not signed in`, act: 'sign in now', how };
};

/** The login card (§4a S5, the same band as a permission): the login that lapsed, and the ways out. Signing in
 *  happens here — `l` hands the terminal to the vendor's own login and the front reopens when it returns. */
const loginRows = (l: Login, width: number): Row[] => {
  const w = loginWords(l);
  return [
    ...band([c('warn', GLYPH.card), p('  '), c('t1', w.title)], width, 1),
    ...band([c('t2', w.why)], width),
    ...band([c('accent', 'l'), p('  '), c('t2', w.act), p('  '), c('t3', w.how)], width),
    ...(l.alternative === null ? [] : band([c('accent', 'u'), p('  '), c('t2', `use ${l.alternative.model} instead`)], width)),
    ...band([c('accent', 'n'), p('  '), c('t2', 'not now')], width),
  ];
};

const blank = (): Row => row('base', []);

/** The live edge's rows: the working row while a turn runs — and **the same height of air while it does not**
 *  (the addendum A5): a live edge that appears and vanishes moves every settled row above it by its own height
 *  each time work starts or stops. A turn that answered has already spent that height on its own end — the
 *  blank row and the `✳ … · done` line the working row settled into — so the edge adds nothing after one: the
 *  row that turned is the row that says done, in the same place, and nothing above it moves. */
const EDGE_ROWS = 2;
const workingRows = (i: ConversationInput): Row[] => {
  const status = statusRowOf(i);
  // The vendor trying again hangs under the working row, or under the reply it broke off (`retry-row.ts`).
  const retry = i.screen.busy && i.screen.retry !== null ? retryRows(i.screen.retry, i.now, i.width) : [];
  if (status !== null) return [blank(), status, ...retry];
  if (retry.length > 0) return [blank(), ...retry];
  return i.screen.lines.at(-1)?.kind === 'ended' ? [] : Array.from({ length: EDGE_ROWS }, blank);
};

/** What you queued while the turn ran: the follow-ups box, `↑` takes the last line back into the composer — and, under
 *  yours, the lines another sender has waiting there, each with who sent it (front-door E2: on 2026-10-27 13 lines
 *  waited behind one chat turn for 26 min, on no screen). A line of the person's own composer carries no sender: it is
 *  this screen's queue, or another screen's, and either way not news here. */
const queuedRows = (i: ConversationInput): readonly Row[] => {
  const theirs = (i.waiting ?? []).flatMap((w) => (w.from === undefined ? [] : [{ ...queuedOf(w.input), from: w.from }]));
  const all = [...i.queue.map(queuedOf), ...theirs];
  return all.length === 0 ? [] : [blank(), ...queueRows(all, i.width, i.screen.questions.some((q) => q.taskId === undefined))];
};

/** The cheap half — the dock's live edge (C1): the login card, the turn's working row and the queue, the only
 *  parts that move with the clock. Rows, so the dock can lay them under the transcript's own (`cockpit-live.ts`).
 *  A running task's own line lives in the transcript, keyed, and ticks as text (C4). */
// The follow-ups wait over the live line (the design, 2026-10-22; the reference CLI's queue sits above its spinner).
export const tailRows = (i: ConversationInput): readonly Row[] => [...(i.screen.login ? [blank(), ...loginRows(i.screen.login, i.width)] : []), ...queuedRows(i), ...workingRows(i)];
