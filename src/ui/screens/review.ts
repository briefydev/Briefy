// S9 — review, hunks with the finding attached (§4a): a reviewer on a different model, with clean context. The
// diff has a real gutter — numbers ghosted, the sign column carrying the colour — and a finding is a tinted
// block attached to its hunk, never a list at the bottom.
import type { RowReview } from '../../core/board-row.js';
import { placeOf } from '../../core/hunks.js';
import { between, build, cellsWide, clipMiddle, clipWords } from '../paint/lay.js';
import { bold, c, p, row, textOf, unbold, widthOf, type Cell, type Ink, type Row, type Screen } from '../paint/model.js';
import type { Rect } from './layout.js';
import { GLYPHS, keysFooter, rightAt, RIGHT, type Hint } from './parts.js';
import { wrapRuns } from './wrap.js';
import { clampBack, windowOf, type Room } from './scroll.js';

const NUM_AT = 3;
/** A finding wraps inside the tinted block, clear of both margins. */
const FIND_WRAP = 68;

export type Hunk = { readonly line: string; readonly sign: ' ' | '−' | '+'; readonly text: string };

type Finding = { readonly level: string; /** What settled it, so that it is drawn as no problem. */ readonly settled?: 'set aside' | 'fixed' | null; readonly by: string; readonly text: string };

export type File = {
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly open?: boolean;
  readonly hunks?: readonly Hunk[];
  readonly finding?: Finding;
};

export type Review = {
  readonly of: string;
  readonly hunks: string;
  readonly blockers: string;
  readonly model: string;
  readonly files: readonly File[];
  /** The change's lock files, said once under the head and never listed (`changes.ts lockSaid`). */
  readonly locks?: string;
  readonly keys: readonly Hint[];
  /** What the first press of `m` or `r` armed, over the keys (`ui/review.ts confirmKey`): the screen covers the room the
   *  line was said in, so the press looked dead and the second one never came (e163, 2026-12-11). */
  readonly said?: string;
};

const SIGN_INK = { ' ': 't3', '−': 'fail', '+': 'ok' } as const;

const fileRow = (f: File, width: number): Row => {
  const open = f.open === true;
  const b = build('base').put('plain', ' ').put(open ? 't2' : 't4', open ? GLYPHS.open : GLYPHS.fold).put('plain', ' ');
  const delta = [c('ok', `+${String(f.added)}`), p('  '), c(f.removed === 0 ? 't4' : 'fail', `−${String(f.removed)}`)];
  b.put(open ? 't1' : 't3', clipMiddle(f.path, Math.max(1, width - b.width() - cellsWide(delta) - 1)));
  return rightAt(b, delta, 'base', width);
};

/** A line of the change: its number, the sign column that carries the colour, and the code. */
const hunkRow = (h: Hunk): Row => {
  const ink = SIGN_INK[h.sign];
  const b = build('sink').pad(NUM_AT).put('t4', h.line).put('plain', ' ').put(h.sign === ' ' ? 't4' : ink, `${GLYPHS.turnMid}${h.sign === ' ' ? '' : h.sign}`);
  return h.text === '' ? b.row() : b.put('plain', ' ').put(ink, h.text).row();
};

/** A finding's first words and its ground: red while it is open, quiet once it is settled. */
const findingHead = (f: Finding): { readonly said: Cell; readonly ground: 'bad' | 'base' } =>
  f.settled === 'fixed' ? { said: c('ok', `✓ ${f.level}`), ground: 'base' } : f.settled === 'set aside' ? { said: c('t3', f.level), ground: 'base' } : { said: c('fail', `⚠ ${f.level}`), ground: 'bad' };

/** The finding, tinted and attached to the hunk it is about — not a list at the bottom of the screen. */
const findingRows = (f: Finding, width: number): readonly Row[] => {
  const { said: head, ground } = findingHead(f);
  return [
    ...wrapRuns([head, p('  '), c('t3', f.by)], Math.max(1, width - FIND_INDENT)).map((line) => row(ground, [p(' '.repeat(FIND_INDENT)), ...line])),
    ...f.text.split('\n').flatMap((said) => wrapRuns([c('t2', said)], Math.max(1, Math.min(FIND_WRAP, width - FIND_INDENT)))).map((line) => row(ground, [p(' '.repeat(FIND_INDENT)), ...line])),
  ];
};
const FIND_INDENT = 4;

const fileRows = (f: File, width: number): readonly Row[] => [
  fileRow(f, width),
  ...(f.hunks ?? []).map(hunkRow),
  ...(f.finding === undefined ? [] : [row('base', [p(' ')]), ...findingRows(f.finding, width), row('base', [p(' ')])]),
];

/** A long task title gets its own row so the review's counts and model stay readable. */
const reviewHead = (v: Review, width: number): readonly Row[] => {
  const head = build('raise').put('plain', ' ').put('t1', 'review').put('plain', ' ');
  const facts = [c('t3', v.hunks), p(' '), c('t4', '·'), p(' '), c('fail', v.blockers), p(' '), c('t4', '·'), p(' '), c('t3', v.model)];
  if (head.width() + widthOf(v.of) + 1 + cellsWide(facts) <= width) return [rightAt(head.put('t3', v.of), facts, 'raise', width)];
  return [
    head.put('t3', clipWords(v.of, Math.max(1, width - head.width()))).row(),
    ...wrapRuns(facts, Math.max(1, width - 1)).map((cells) => row('raise', [p(' '), ...cells])),
  ];
};

const reviewFoot = (keys: readonly Hint[], width: number, paging = false): readonly Row[] => width >= RIGHT && !paging ? keysFooter(keys) : [
  row('base', [p(' ')]),
  ...hintRows(keys, Math.max(1, width - 1), { key: 'accent', label: 't3', gap: FOOT_GAP }).map((cells) => row('base', [p(' '), ...cells])),
];
const FOOT_GAP = 3;
/** The armed press's line over the keys, where one is armed (`Review.said`). */
const saidRows = (said: string | undefined, width: number): readonly Row[] => (said === undefined ? [] : [row('base', [p(' '), c('warn', clipWords(said, Math.max(1, width - 1)))])]);

export const reviewScreen = (v: Review, width: number = RIGHT, viewport?: { readonly rows: number; readonly top: number }): Screen & { readonly room: Room } => {
  const head = [...reviewHead(v, width), ...(v.locks === undefined ? [] : [row('base', [p(' '), c('t3', clipWords(v.locks, Math.max(1, width - 1)))])]), row('base', [p(' ')])];
  const body = v.files.flatMap((f) => fileRows(f, width));
  const said = saidRows(v.said, width);
  let foot = reviewFoot(v.keys, width);
  const height = viewport?.rows ?? head.length + body.length + said.length + foot.length;
  const paging = head.length + body.length + said.length + foot.length > height;
  if (paging) foot = reviewFoot([{ key: 'PgUp/PgDn', label: 'scroll' }, { key: 'Home/End', label: 'ends' }, ...v.keys], width, true);
  const shown = Math.max(1, height - head.length - said.length - foot.length);
  const top = clampBack(viewport?.top ?? 0, { total: body.length, shown });
  if (paging) foot = [row('base', [p(' '), c('t4', `${String(top + 1)}–${String(Math.min(body.length, top + shown))} of ${String(body.length)} rows`)]), ...foot.slice(1)];
  return {
    id: 'S9',
    name: `briefy — review ${v.of.split(' ')[0] ?? ''}`,
    room: { total: body.length, shown, from: top },
    rows: [...head, ...windowOf(body, { shown, back: top, anchor: 'top' }), ...said, ...foot],
  };
};

/** The chords S9 answers to, in the spec's order — the live screen and the spec's own scenario share them.
 *
 *  `r` and `x` are the two keys pass 4 §1 names, and they are what makes `/hunks`, `/reject` and `/dismiss`
 *  deletable: the pane walks the hunks, `r` takes one back as a commit of yours, `x` disagrees with what the
 *  reviewer said and asks why in the composer. `n` and `d` still answer the same two actions (`ui/review.ts`),
 *  so nobody's hands have to relearn anything; the footer advertises the letters of the verbs. */
export const REVIEW_KEYS: readonly Hint[] = [
  { key: '^G', label: 'next hunk' },
  { key: 'e', label: 'edit here' },
  { key: 'r', label: 'take back' },
  { key: 'x', label: 'dismiss' },
  { key: 'm', label: 'merge' },
  { key: 'esc', label: 'back' },
];

/** The spec's own scenario (§4a S9). */
const LIMIT_ADDED = 42;
const UPLOAD_ADDED = 8;
const UPLOAD_REMOVED = 3;
const TEST_ADDED = 26;

export const REVIEW_DEMO: Review = {
  of: '#11 extract the rate limiter',
  hunks: '3 hunks',
  blockers: '1 must-fix',
  model: 'sonnet-5',
  files: [
    { path: 'src/limit.ts', added: LIMIT_ADDED, removed: 0 },
    {
      path: 'src/routes/upload.ts',
      added: UPLOAD_ADDED,
      removed: UPLOAD_REMOVED,
      open: true,
      hunks: [
        { line: '14', sign: ' ', text: "import { rateLimit } from '../limit.js'" },
        { line: '⋯', sign: ' ', text: '' },
        { line: '31', sign: '−', text: 'const r = await handle(req)' },
        { line: '31', sign: '+', text: 'const r = await rateLimit(ip, () => handle(req))' },
      ],
      finding: {
        level: 'must-fix',
        by: 'reviewer',
        text: 'ip comes from x-forwarded-for and is attacker-controlled. The limit key should be the authenticated user id, or this is bypassable per request.',
      },
    },
    { path: 'src/routes/upload.test.ts', added: TEST_ADDED, removed: 0 },
  ],
  keys: REVIEW_KEYS,
};

type ReviewFinding = {
  readonly path: string;
  readonly line: number;
  readonly claim: string;
  readonly sentence: string;
  readonly blocking: boolean;
  /** What settled it, said in place of its lane. */
  readonly settled?: string;
  readonly code: string;
};

type FindingReview = {
  readonly taskId: string;
  readonly age: string;
  readonly fact: RowReview | undefined;
  readonly findings: readonly ReviewFinding[];
  readonly selected: number;
};

const TEXT_AT = 3;
const SIDES = 2;
const HIGH_CONFIDENCE = 0.8;
const MEDIUM_CONFIDENCE = 0.5;

const verdict = (fact: RowReview | undefined): Cell => {
  if (fact === undefined || fact.state === 'none') return c('t3', 'Not reviewed');
  if (fact.state === 'failed') return c('fail', 'Not reviewed');
  return fact.blocking > 0 ? c('fail', 'Blocked') : c('ok', 'Ready');
};

const confidence = (value: number): string =>
  `${value >= HIGH_CONFIDENCE ? 'high' : value >= MEDIUM_CONFIDENCE ? 'medium' : 'low'} confidence`;

/** A full-width band on the row's shared surface, including its trailing spaces. */
const band = (r: Row, width: number): Row => {
  const clipped = between(r.cells, 0, width);
  const padded = [...clipped, p(' '.repeat(Math.max(0, width - cellsWide(clipped))))];
  if (r.surface !== 'pick' && r.surface !== 'inspect') return row(r.surface, padded);
  let at = 0;
  return row(r.surface, padded.map((cell) => {
    const shaded = { ...cell, paint: { ...cell.paint, sheen: { width, at } } };
    at += widthOf(cell.text);
    return shaded;
  }));
};

/** Keep the right-hand fact at the inside's last column, with a clear cell before it. */
const paired = (claim: Cell, right: Cell, width: number, prefix: Row): Row => {
  const tailRoom = Math.max(0, width - TEXT_AT - SIDES);
  const tail = { ...right, text: tailRoom === 0 ? '' : clipMiddle(right.text, tailRoom) };
  const room = Math.max(0, width - SIDES - TEXT_AT - widthOf(tail.text));
  const lead = [...prefix.cells, { ...claim, text: room === 0 ? '' : clipWords(claim.text, room) }];
  return row(prefix.surface, [...lead, p(' '.repeat(Math.max(1, width - 1 - widthOf(tail.text) - cellsWide(lead)))), tail, p(' ')]);
};

const shortPlace = (f: ReviewFinding): string => placeOf({ ...f, path: f.path.split('/').at(-1) ?? f.path });
/** Where a finding is, beside its claim: the whole path where the claim is still said whole, else the file alone. A
 *  narrow pane spent the row on `src/http/upload.ts:118` and cut the claim to `Keep…` — the words you choose a
 *  finding by (2026-11-26). The details under the list say the file and its code either way. */
const whereOf = (f: ReviewFinding, width: number): string => {
  const whole = placeOf(f);
  return widthOf(f.claim) + 1 + widthOf(whole) <= width - SIDES - TEXT_AT ? whole : shortPlace(f);
};

const findingLine = (f: ReviewFinding, selected: ReviewFinding | undefined, width: number): Row => {
  const claim = c('t2', f.claim);
  return paired(f === selected ? bold(claim) : claim, c('t4', whereOf(f, width)), width, row(f === selected ? 'pick' : 'none', [p(' '), c('t3', '○'), p(' ')]));
};

/** Wrap whole key/word hints together; a narrow pane must not strand a key on the previous row. */
const hintRows = (hints: readonly Hint[], room: number, look: { readonly key: Ink; readonly label: Ink; readonly gap: number } = { key: 't2', label: 't4', gap: KEY_GAP }): readonly (readonly Cell[])[] => {
  const rows: Cell[][] = [[]];
  for (const hint of hints) {
    const cells = [c(look.key, hint.key), p(' '), c(look.label, hint.label)];
    const last = rows.at(-1) ?? [];
    if (last.length > 0 && cellsWide(last) + look.gap + cellsWide(cells) > room) rows.push(cells);
    else last.push(...(last.length === 0 ? [] : [p(' '.repeat(look.gap))]), ...cells);
  }
  return rows;
};
const KEY_GAP = 4;
/** A narrow pane keeps its keys on one row, as the board's own foot does (`board-inspector.ts`): at four columns apart
 *  `esc back` fell to a row of its own. */
const WIDE = 50;
const NARROW_GAP = 2;

/** A bounded paragraph still signals that there is more to read. */
const limitedLines = (text: string, ink: Ink, room: number, limit: number): readonly (readonly Cell[])[] => {
  const lines = wrapRuns([c(ink, text)], room);
  if (lines.length <= limit) return lines;
  const tail = lines.slice(limit - 1).map((cells) => textOf(row('none', cells))).join(' ');
  return [...lines.slice(0, limit - 1), [c(ink, clipWords(tail, room))]];
};

const inspector = (f: ReviewFinding, width: number, height: number): readonly Row[] => {
  const room = Math.max(1, width - TEXT_AT - 1);
  const line = (cells: readonly Cell[]): Row => row('inspect', [p(' '.repeat(TEXT_AT)), ...cells]);
  const code = limitedLines(f.path === '' ? placeOf(f) : `${shortPlace(f)} ${f.code === '' ? 'Code not in this diff' : f.code}`, 't3', room, CODE_LINES).map(line);
  const proseRoom = Math.max(1, height - INSPECT_FIXED - code.length);
  return [
    row('inspect', []),
    paired(bold(c('t1', f.claim)), c('t3', f.settled ?? (f.blocking ? 'blocking' : 'advisory')), width, row('inspect', [p(' '.repeat(TEXT_AT))])),
    ...limitedLines(f.sentence, 'prose', room, proseRoom).map(line),
    row('inspect', []),
    ...code,
    row('inspect', []),
  ];
};
/** Top, title, internal gap and bottom, excluding wrapped prose and code. */
const INSPECT_FIXED = 4;
const CODE_LINES = 2;
/** Two lane heads and the selected finding. */
const LANE_MINIMUM = 3;

/** Keep both lane counts visible when the body needs a window; the selected row gets the first slot. */
const laneWindow = (rows: readonly Row[], room: number): readonly Row[] => {
  if (rows.length <= room) return rows;
  const kept = new Set(rows.flatMap((r, at) => r.surface === 'pick' || r.cells.some((cell) => cell.text === 'Blocking' || cell.text === 'Advisory') ? [at] : []));
  const candidates = rows.map((r, at) => ({ at, blank: r.cells.length === 0 })).sort((a, b) => Number(a.blank) - Number(b.blank));
  for (const { at } of candidates) if (kept.size < room) kept.add(at);
  return rows.filter((_, at) => kept.has(at)).slice(0, room);
};

const headerFacts = (fact: RowReview | undefined): readonly Cell[] => fact === undefined ? [verdict(fact)] : [
  verdict(fact),
  ...(fact.confidence === null ? [] : [c('t3', confidence(fact.confidence))]),
  ...(fact.upTo === '' ? [] : [c('t3', `up to ${fact.upTo}`)]),
];

const header = (v: FindingReview, width: number): readonly Row[] => {
  const head = row('none', [p(' '), unbold(c('t1', `#${v.taskId}`)), c('t3', v.age === '' ? '' : ` · ${v.age}`)]);
  const factsRows: Cell[][] = [[]];
  for (const fact of headerFacts(v.fact)) {
    const last = factsRows.at(-1) ?? [];
    if (last.length > 0 && cellsWide(last) + FACT_GAP + widthOf(fact.text) > width - SIDES) factsRows.push([fact]);
    else last.push(...(last.length === 0 ? [] : [p(' · ')]), fact);
  }
  return [head, ...factsRows.map((cells) => row('none', [p(' '), ...cells])), row('none', [])];
};
const FACT_GAP = 3;

const lane = (head: { readonly name: string; readonly count: number | undefined }, findings: readonly ReviewFinding[], selected: ReviewFinding | undefined, width: number): readonly Row[] => [
  row('none', [p(' '), c('t3', head.name), p(' '), c('t4', String(head.count ?? findings.length))]),
  ...findings.map((f) => findingLine(f, selected, width)),
];

const PANE_KEYS: readonly Hint[] = [
  { key: '↑↓', label: 'finding' }, { key: '[ ]', label: 'tabs' }, { key: 'esc', label: 'back' },
];

/** Local interior rows only: the second wave owns placing this screen and routing its keys. */
export const findingReview = (v: FindingReview, rect: Rect): Screen => {
  const width = Math.max(0, rect.w);
  const height = Math.max(0, rect.h);
  const selected = v.findings[Math.max(0, Math.min(v.findings.length - 1, v.selected))];
  const lanes = [
    ...lane({ name: 'Blocking', count: v.fact?.blocking }, v.findings.filter((f) => f.blocking), selected, width),
    row('none', []),
    ...lane({ name: 'Advisory', count: v.fact?.other }, v.findings.filter((f) => !f.blocking), selected, width),
  ];
  const heads = header(v, width);
  const foot = hintRows(PANE_KEYS, Math.max(1, width - SIDES), { key: 't2', label: 't4', gap: width < WIDE ? NARROW_GAP : KEY_GAP }).map((cells) => row('none', [p(' '), ...cells]));
  const detailRoom = Math.max(0, height - heads.length - foot.length - LANE_MINIMUM - 1);
  const empty = v.fact !== undefined && v.fact.blocking + v.fact.other > 0 ? 'Finding details not held' : 'No findings to show';
  const proposed = selected === undefined ? [row('none', [p(' '), c('t3', empty)])] : inspector(selected, width, detailRoom);
  const detail = proposed.length <= detailRoom ? proposed : [];
  const listRoom = Math.max(0, height - heads.length - detail.length - foot.length - 1);
  const list = laneWindow(lanes, listRoom);
  const content = [...heads, ...list, row('none', []), ...detail];
  const room = Math.max(0, height - foot.length);
  const rows = [...content.slice(0, room), ...Array.from({ length: Math.max(0, room - content.length) }, () => row('none', [])), ...foot].slice(-height);
  return { id: 'review', name: `review #${v.taskId}`, rows: height === 0 ? [] : rows.map((r) => band(r, width)) };
};
