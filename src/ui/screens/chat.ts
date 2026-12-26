// The conversation screens (§4a C1–C3): a question answered, tool activity as one grammar, and what working
// looks like while you keep typing. Everything a worker does is one line — `⏺` the call, `⎿` its result — and
// only a failure carries colour, so a red line on a screen of forty means something.
import { type Cell, type Ink, type Row, type Screen, bold, c, owned, p, row, widthOf } from '../paint/model.js';
import { composer, GLYPHS, hints, result, RIGHT, spine, tool, turnOpen, type Hint } from './parts.js';
import { code, ref, replyRows, spoken, streamingReplyRows, t, type Block } from './reply.js';
import { blocksOf } from './blocks.js';
import { build, cellsWide, clipWords } from '../paint/lay.js';
import { GLYPH } from '../../core/glyphs.js';
import { senderWords } from '../../core/relay.js';
import { editRows, type Edit } from './edit-diff.js';
import { toolRows, type ToolRow } from './tool-rows.js';
import { doneRows, type Done } from './done-card.js';

/** What a call ended in, said in the fact column: a count, a file delta, an exit code, or still running. */
export type Fact =
  | { readonly kind: 'note'; readonly text: string }
  | { readonly kind: 'delta'; readonly added: number; readonly removed: number }
  | { readonly kind: 'exit'; readonly code: number }
  | { readonly kind: 'running' }
  | { readonly kind: 'none' };

export type Call = {
  readonly verb: string;
  readonly subject: readonly Cell[];
  readonly fact: Fact;
  /** What it returned, if anything came back worth a line. */
  readonly result?: readonly Cell[];
  /** A fact about the result — a duration, a count — in the right-hand column. */
  readonly resultRight?: readonly Cell[];
  /** What goes in front of the call: a timestamp and a spine, on the worker's own screen. */
  readonly gutter?: readonly Cell[];
  /** The ink on the call's own dot, where it is not simply how it ended. */
  readonly ink?: Ink;
  /** The right margin the row is laid out to, where it is not the page's own: the conversation's width. */
  readonly to?: number;
  /** The change this call made, where it is an edit (Phase 2, #1): drawn under the row when `open` — the latest
   *  edit is — and folded into the row's counts when not. */
  readonly edit?: { readonly change: Edit; readonly open: boolean };
  /** The call's own id on the wire, which is what a press on its row folds it by (slice #2). */
  readonly id?: string;
  /** Its result is there and folded away (slice #2): the row is still a target, or it could never be unfolded. */
  readonly folded?: true;
  /** The pane's own reading of the call (T18 row 2): its kind, its state, its duration, its lines. Set only on
   *  a worker's live timeline; absent, the row is the conversation's plain line. */
  readonly tool?: ToolRow;
  /** A note whose words are still being written (`worker.delta`): laid out by the streaming parse, with the cursor. */
  readonly writing?: true;
  /** The glyph a note opens on where it is not the dot: a thought's `✻` (the design, 2026-10-22). */
  readonly mark?: string;
  /** A leg's checkpoint (S265), drawn as its one hand-over line: which step, what it did last, what is next. */
  readonly handover?: { readonly leg: number; readonly done: string; readonly next: string };
  /** A worker's closing report, drawn as its done card (`done-card.ts`). */
  readonly done?: Done;
};

export type Chat = { readonly you: { readonly text: string; readonly at: string }; readonly calls: readonly Call[]; readonly reply: readonly Block[] };

const RUNNING = 'running…';

const factCells = (fact: Fact): readonly Cell[] => {
  switch (fact.kind) {
    case 'note':
      return [c('t4', fact.text)];
    case 'delta':
      return [c('ok', `+${String(fact.added)}`), p(' '), c('fail', `−${String(fact.removed)}`)];
    case 'exit':
      return [c(fact.code === 0 ? 'ok' : 'fail', `exit ${String(fact.code)}`)];
    case 'running':
      return [c('warn', RUNNING)];
    case 'none':
      return [];
  }
};

const failed = (fact: Fact): boolean => fact.kind === 'exit' && fact.code !== 0;

/** A call and, under it, whatever it returned — and, where the pane has read the call as a tool of a kind, its
 *  own rows in place of the flat line (T18 row 2). The hunk of an edit follows either way: one owner (R7). */
export const callRows = (call: Call): readonly Row[] => [
  ...(call.tool === undefined ? plainRows(call) : toolRows(call, call.tool, factCells(call.fact))),
  ...(call.edit?.open === true ? editRows(call.edit.change, { to: call.to ?? RIGHT, expanded: call.tool?.expanded === true }) : []),
];

const plainRows = (call: Call): readonly Row[] => {
  if (call.done !== undefined) return doneRows(call.done, call.to ?? RIGHT);
  return call.handover === undefined ? lineRows(call) : [handoverRow(call.handover, call.to ?? RIGHT)];
};

const lineRows = (call: Call): readonly Row[] =>
  call.verb === '' && call.gutter === undefined ? noteRows(call) : [
    target(tool({ ink: call.ink ?? (failed(call.fact) ? 'fail' : 'accent'), verb: call.verb, subject: call.subject, fact: factCells(call.fact), ...(call.gutter === undefined ? {} : { gutter: call.gutter }), ...(call.to === undefined ? {} : { to: call.to }) }), call),
    ...(call.result === undefined ? [] : [result(call.result, call.resultRight ?? [], call.to)]),
  ];

/** The columns a note's own words keep, under the dot: the glyph and the space after it. */
const UNDER_DOT = 2;

/** **A note is prose, and prose is the reply's** (the drive's row 8; the owner, 2026-10-22: "i still dont see worker
 *  conversation like agent conversation"). A worker's own words are not a call: they take the dot and then as many
 *  rows as the words need. They were wrapped plain, so `the bare \`.cursor/rules\` file` showed its backticks and
 *  `**not**` its stars; now they are laid out by the reply's own blocks (`reply.ts`), as the chat's answer is — a code
 *  span in the accent, a list numbered, a fence sunken — and words still being written by its streaming parse
 *  (`streamed.ts`), which draws an open mark as what it opens, so the sentence that lands takes nothing back (R7). */
const noteRows = (call: Call): readonly Row[] => {
  const ink = call.ink ?? 't2';
  const said = call.subject.map((cell) => cell.text).join('').trimEnd();
  const width = Math.max(UNDER_DOT + 1, call.to ?? RIGHT);
  const w = { prose: width, full: width };
  const laid = call.writing === true ? streamingReplyRows(said, w) : replyRows(blocksOf(said), w);
  // A quiet note — a thought's `Thought for 6s`, a hand-over — keeps its quiet ink through the layout: prose is lit, a
  // thought is not.
  const rows = QUIET.has(ink) ? laid.map((r) => ({ ...r, cells: r.cells.map((cell) => (cell.ink === 'prose' ? { ...cell, ink } : cell)) })) : laid;
  const [first, ...rest] = rows;
  return first === undefined ? [] : [{ ...first, cells: [c(ink, `${call.mark ?? GLYPHS.tool} `), ...first.cells.slice(1)] }, ...rest];
};

/** **A leg's checkpoint is one dim line** (the design, 2026-10-22): `↻ Handed over at step 3 · done: the fetch and its
 *  test · next: add the before cursor` — what it did last and what it hands on, cut to the row, the next step kept
 *  first; never the paragraph it wrote, which said the brief again on every leg (#1439: fourteen of them, near the same). */
const handoverRow = (h: NonNullable<Call['handover']>, to: number): Row => {
  const head = `${GLYPH_HANDOVER} ${handedOver(h.leg)}`;
  const room = Math.max(0, to - widthOf(head));
  const next = h.next === '' ? '' : clipWords(h.next, Math.max(0, Math.ceil(room * NEXT_SHARE) - NEXT.length));
  const done = h.done === '' ? '' : clipWords(` · done: ${h.done}`, Math.max(0, room - (next === '' ? 0 : NEXT.length + widthOf(next))));
  const b = build('base').put('t3', head).put('t3', done);
  return (next === '' ? b : b.put('t3', NEXT).put('t2', next)).row();
};
const NEXT = ' · next: ';
const GLYPH_HANDOVER = '↻';
const handedOver = (leg: number): string => `Handed over${leg > 0 ? ` at step ${String(leg)}` : ''}`;

/** The same hand-over as plain words, uncut: what a surface without the pane's row reads (R7). */
export const handoverWords = (h: NonNullable<Call['handover']>): string =>
  [handedOver(h.leg), h.done === '' ? '' : `done: ${h.done}`, h.next === '' ? '' : `next: ${h.next}`].filter((part) => part !== '').join(' · ');
/** The share of a hand-over line's room its next step may take: it is the half worth reading. */
const NEXT_SHARE = 0.6;

/** The inks of a note that is said quietly: a thought's line (`worker-thinking.ts`), a leg's hand-over. */
const QUIET: ReadonlySet<Ink> = new Set(['t3', 't4']);


/** The row a call is drawn on stands for the call (slice #2) when there is something under it to fold — a
 *  change, a result, or a result folded away — and the call has a name to fold it by. `open` is what was drawn,
 *  so a press toggles what it sees rather than what it guesses. */
const target = (r: Row, call: Call): Row => {
  if (call.id === undefined || (call.edit === undefined && call.result === undefined && call.folded !== true)) return r;
  return owned(r, { kind: 'call', id: call.id, open: call.edit?.open === true || call.result !== undefined });
};

const blank = (): Row => row('base', [p(' ')]);

/** C1 — a question, answered: the turn, what it read, and the reply, streamed. */
export const chatScreen = (v: Chat): Screen => ({
  id: 'C1',
  name: 'briefy — chat',
  rows: [
    turnOpen('you', v.you.at),
    spine(GLYPHS.turnMid, [c('t2', v.you.text)]),
    spine(GLYPHS.turnClose, []),
    blank(),
    ...v.calls.flatMap(callRows),
    blank(),
    ...spoken(replyRows(v.reply)),
    blank(),
    composer([c('t1', GLYPHS.cursor)]),
  ],
});

export type Tools = { readonly calls: readonly Call[]; readonly hint: string };

/** C2 — tool activity: one grammar, repeats folded, colour only where something failed. */
export const toolsScreen = (v: Tools): Screen => ({
  id: 'C2',
  name: 'briefy — tools',
  rows: [...v.calls.flatMap(callRows), blank(), row('base', [p('    '), c('t4', v.hint)])],
});

/** What the worker is doing right now, in the three words it can be doing. */
export type Doing =
  /** `spend` is cells, not a word: a price and a context count are styled apart (`units.ts` `spendCells`). */
  | { readonly kind: 'thinking'; readonly elapsed: string; readonly spend: readonly Cell[]; /** How deep the thought has gone, in place of `thinking` (`thinking it over`, task row 98). */ readonly verb?: string }
  | { readonly kind: 'running'; readonly command: string; readonly elapsed: string; readonly spend: readonly Cell[]; /** The word in place of `running`, where the row knows what kind of thing is out — `reading`, `editing` (T18 row 1). */ readonly verb?: string }
  | { readonly kind: 'waiting'; readonly note: string; readonly elapsed: string };

/** A line in the follow-ups box: yours, or one another sender has waiting (`from`, front-door E2) — which no key of
 *  yours takes back, so the box offers its keys only over a line of yours. */
export type Queued = { readonly shell: boolean; readonly text: string; readonly from?: string };
/** A line as typed, in the box: a `!` line is the shell's. */
export const queuedOf = (q: string): Queued => (q.startsWith('!') ? { shell: true, text: q.slice(1).trim() } : { shell: false, text: q });

export type Working = {
  readonly call: Call;
  readonly doing: readonly Doing[];
  readonly queue: readonly Queued[];
  readonly draft: string;
  readonly hints: readonly Hint[];
  readonly status: string;
};

const INTERRUPT = 'esc to interrupt';
const SPIN = '✳';
/** Three spaces between the instruments on a working line. */
export const MARGIN = 3;

/** `✳ thinking   4s   1.2k   esc to interrupt` — never a bare spinner: always the elapsed time, the spend and
 *  the way out (the page's Never table). The glyph is the caller's, because the live one turns. It stands at the
 *  first column like every glyph that opens a block (the owner, 2026-09-16): it is the row the finished turn's
 *  `✳ 8s · 1.2k · done 11:35` settles into, and the two must not sit in different columns. */
/** `hint` is the trailing word: Esc interrupts the turn you are watching, and in a worker's own pane it
 *  interrupts nothing — the keys there are the cockpit's, so that pane passes `''` and the row ends at the
 *  spend (P1). */
/** The row's verb: `thinking`, `running`, or the words the caller knows better (`reading`, T18 row 1; `deep in
 *  thought`, task row 98). */
export const wordOf = (d: Doing): string => (d.kind === 'waiting' ? d.kind : (d.verb ?? d.kind));

/** **The live line's words** (the design, 2026-10-22; the reference CLIs' `✶ Cogitating… (1m 12s · ↓ 3.4k)`): the step
 *  as a line says it, capitalised and running on — `Merging g125…`, `Thinking it over…` — one cell, so the shimmer and
 *  the fade find it (`front-row.ts lit`). */
export const liveWords = (d: Exclude<Doing, { kind: 'waiting' }>): string => {
  const said = d.kind === 'running' && d.command !== '' ? `${wordOf(d)} ${d.command}` : wordOf(d);
  // A sentence of the model's that already runs on, or ends, runs on once.
  let words = said;
  while (words.endsWith('…') || words.endsWith('.')) words = words.slice(0, -1);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}…`;
};

/** `glyph` and `clock` are the caller's moving cells (`paint/moving.ts`): the star that breathes and the clock that runs
 *  between frames; absent, the still star and the elapsed words. */
export const doingRow = (d: Doing, o: { readonly glyph?: Cell; readonly clock?: Cell; readonly to?: number; readonly hint?: string } = {}): Row => {
  const to = o.to ?? RIGHT;
  // `◉` is the needs-you state and wears its red (T17); the card it points at keeps its own `warn` ground.
  if (d.kind === 'waiting') {
    const lead = [c('fail', GLYPH.needsYou), p(' '), c('t2', 'waiting on you'), p(' ')];
    // The clock stays on the row; what waits gives way to it, and says it was cut.
    const room = to - cellsWide(lead) - widthOf('· ') - 1 - widthOf(d.elapsed);
    return build('base').putAll(lead).put('t3', `· ${clipWords(d.note, Math.max(1, room))}`).endAt(to, 't4', d.elapsed).row();
  }
  // The live line a worker's pane draws too (`status-row.ts`): the breathing star in the accent the design gives it,
  // the step bright, and what it has cost dim in brackets — `✶ Merging g125… (20s · 1.2k)` — then the way out.
  const b = build('base').cell(o.glyph ?? c('accent', SPIN)).put('plain', ' ').cell(bold(c('t1', liveWords(d)))).put('t4', ' (').cell(o.clock ?? c('t4', d.elapsed));
  if (d.spend.length > 0) b.put('t4', ' · ').putAll(d.spend);
  const spent = b.put('t4', ')');
  const hint = o.hint ?? INTERRUPT;
  return (hint === '' ? spent : spent.pad(MARGIN).put('t4', hint)).row();
};

/** **What you said while it works waits in a box** (the design, 2026-10-22; Cursor's queued follow-ups, the reference CLI's
 *  gray rows above its spinner): `┌ follow-ups` and its keys, then each line on `○`, all on the warn ground across the
 *  width — over the live line, which is where the turn is. The keys are the box's own on an empty line (`keymap.ts
 *  inputRest`, `keymap-cmd.ts sendNow`): `↑` takes the last line back, `⏎` stops the answer and sends every line, `esc`
 *  stops it. */
const QUEUE_KEYS = ['↑ edit · ⏎ send now · esc stop', '↑ edit · ⏎ send now', '↑ edit'] as const;
const CARD_KEYS = ['↑ edit · esc stop', '↑ edit'] as const;
const QUEUE_HEAD = ' ┌ follow-ups';
/** The least air between the box's word and its keys. */
const KEYS_AIR = 2;
const QUEUE_HELD = `${QUEUE_HEAD} · waiting on your card`;
const headOf = (card: CardUp): string => (card === 'holds' ? QUEUE_HELD : QUEUE_HEAD);
/** A card up: the chat's own, which `holds` the turn, or another's. Enter is the card's either way. */
export type CardUp = 'holds' | 'another' | null;
const queueKeys = (head: string, to: number, card: CardUp): string => (card === null ? QUEUE_KEYS : CARD_KEYS).find((keys) => widthOf(head) + KEYS_AIR + widthOf(keys) <= to - 1) ?? '';
/** One waiting line on one row, its own words cut to what its sender's leave, and marked. */
const queuedRow = (q: Queued, to: number): Row => {
  const lead = [p(' '), c('t3', '○ '), ...(q.from === undefined ? [] : [c('t3', `${senderWords(q.from)} › `)]), ...(q.shell ? [c('t3', '!'), p(' ')] : [])];
  return row('warn', [...lead, c('warn', clipWords(q.text.replace(/\s+/gu, ' ').trim(), Math.max(1, to - cellsWide(lead))))]);
};
/** Where the chat's own card holds the turn, the box says that is what its lines wait on. */
export const queueRows = (queue: readonly Queued[], to: number = RIGHT, card: CardUp = null): readonly Row[] => [
  build('warn').put('warn', clipWords(headOf(card), to)).endAt(to - 1, 't3', queue.some((q) => q.from === undefined) ? queueKeys(headOf(card), to, card) : '').row(),
  ...queue.map((q) => queuedRow(q, to)),
].map((r) => {
  const fill = Math.max(0, to - r.cells.reduce((n, cell) => n + widthOf(cell.text), 0));
  return { ...r, cells: [...r.cells, ...(fill === 0 ? [] : [p(' '.repeat(fill))])].map((cell) => ({ ...cell, surface: 'warn' as const })) };
});

/** C3 — working, and queueing while it works: three states, three words, never a bare spinner. */
export const workingScreen = (v: Working): Screen => ({
  id: 'C3',
  name: 'briefy — working',
  rows: [
    ...callRows(v.call),
    blank(),
    ...v.doing.map((d) => doingRow(d)),
    blank(),
    ...queueRows(v.queue),
    blank(),
    composer([c('t2', v.draft), c('t1', GLYPHS.cursor)]),
    hints(v.hints, [c('t3', v.status)]),
  ],
});

/** The spec's own scenario (§4a C1–C3), so the screens are drawn from state rather than transcribed. */
const CODE = [
  'async function retry(fn, req) {',
  '  for (let i = 0; i < 3; i++) {',
  '    const r = await fn(req)          // not rateLimit(…)',
  '    if (r.status < 500) return r',
  '  }',
  '}',
];
const FIRST_LINE = 47;

export const CHAT_DEMO: Chat = {
  you: { text: 'why does the upload route bypass the limiter on retries?', at: '14:02' },
  calls: [
    { verb: 'read', subject: [c('t2', 'src/routes/upload.ts')], fact: { kind: 'note', text: '184 lines' } },
    { verb: 'grep', subject: [c('t2', 'rateLimit')], fact: { kind: 'note', text: '4 hits · 3 files' }, result: [c('t4', 'src/limit.ts:22 · src/routes/upload.ts:31 · src/routes/export.ts:18')] },
  ],
  reply: [
    { kind: 'text', runs: [t('Because the retry path calls '), code('handle()'), t(' directly.')] },
    { kind: 'heading', level: 1, runs: [c('t1', 'What happens')] },
    {
      kind: 'list',
      ordered: true,
      start: 1,
      items: [
        [t('upload() wraps the first attempt in '), code('rateLimit(…)')],
        [t('on a 5xx it calls '), code('retry(handle, req)'), t(' — line 47')],
        [t('retry invokes the raw handler, so the limiter never runs again')],
      ].map((runs) => ({ inner: [{ block: { kind: 'text', runs }, apart: false }], apart: false })),
    },
    { kind: 'code', lang: 'ts', file: 'src/routes/upload.ts', firstLine: FIRST_LINE, lines: CODE },
    { kind: 'quote', inner: [{ block: { kind: 'text', runs: [c('t3', 'The limiter is per-request, not per-attempt. Three retries cost one token.')] }, apart: false }] },
    { kind: 'text', runs: [t('Two ways out — wrap '), code('retry'), t(' itself, or move the limiter into the middleware you sketched in '), ref('#11'), t('.')] },
  ],
};

const READ = 4;
const LINES = 412;
const ADDED = 8;
const REMOVED = 3;
const TYPECHECK = 2;

export const TOOLS_DEMO: Tools = {
  calls: [
    { verb: 'read', subject: [c('t2', 'src/limit.ts')], fact: { kind: 'note', text: '96 lines' } },
    { verb: 'read', subject: [c('t2', `${String(READ)} files`)], fact: { kind: 'note', text: `${GLYPHS.fold} ${String(LINES)} lines total` } },
    { verb: 'edit', subject: [c('t2', 'src/routes/upload.ts')], fact: { kind: 'delta', added: ADDED, removed: REMOVED } },
    { verb: 'bash', subject: [c('t2', 'npm test -- upload')], fact: { kind: 'exit', code: 0 }, result: [c('t4', '18 passing, 0 failing')], resultRight: [c('t4', '1.4s')] },
    { verb: 'bash', subject: [c('t2', 'npm run typecheck')], fact: { kind: 'exit', code: TYPECHECK }, result: [c('fail', "src/limit.ts:22  Type 'string' is not assignable to 'RateKey'")] },
    { verb: 'grep', subject: [c('t2', 'x-forwarded-for')], fact: { kind: 'note', text: '0 hits · no files' } },
  ],
  hint: '^O expands every call with timestamps and the model that made it',
};

export const WORKING_DEMO: Working = {
  call: { verb: 'edit', subject: [c('t2', 'src/routes/upload.ts')], fact: { kind: 'delta', added: ADDED, removed: REMOVED } },
  doing: [
    { kind: 'thinking', elapsed: '4s', spend: [c('t4', '1.2k')] },
    { kind: 'running', command: 'npm test', elapsed: '11s', spend: [c('t4', '1.2k')] },
    { kind: 'waiting', note: 'a card is open', elapsed: '2m11s' },
  ],
  queue: [
    { shell: false, text: 'also move the export route onto the middleware' },
    { shell: true, text: 'npm run lint' },
  ],
  draft: 'and add a table test for the retry path',
  hints: [
    { key: '⇧⇥', label: 'accept edits' },
    { key: '^T', label: 'tasks' },
    { key: '^K', label: 'deck' },
  ],
  status: 'sonnet-5 · 18% ctx',
};
