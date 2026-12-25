// **A front call's second row, live** (task row 100; the owner: "make user feel briefy is alive in every step"). A call
// was one dim row and nothing more until its answer landed under it — the owner's browser goal sat 29 s as `● browser
// do · url` with nothing moving. Now a call out has its `⎿` row from the moment it starts, the way a running task's card
// has its ticking one (C4): the still star, what it is on — a browser goal's planning, steps and checks as they go — and
// its own clock in the column its duration will settle into. The answer takes that row's place, under its own call:
// calls sent together answer in any order, and each answer used to land under whichever call was drawn last.
//
// A call is known by its place, not only by its id (the row 100 review): ids repeat — every `!` line's call is `shell`,
// every spoken brief's `spoken`, and Briefy's own calls count `m1, m2…` again after each daemon start while the replay
// still holds the old ones. An answer belongs to the newest call before it with its id that has none yet.
import { bold, c, owned, p, widthOf, type Cell, type Ink, type Row, type RowHit } from '../paint/model.js';
import { movingBlink, movingClock, movingStar } from '../paint/moving.js';
import { took } from '../paint/units.js';
import { counted, GLYPHS, result, resultRows } from './parts.js';
import { build, clipWords } from '../paint/lay.js';
import { capital, notDoneOf, pastOf } from '../doing-words.js';
import type { Keyed } from '../state.js';
import { wrapRuns } from './wrap.js';

type Call = Extract<Keyed, { kind: 'call' }>;
type Answer = Extract<Keyed, { kind: 'result' }>;

/** Each call's answer by the call's line, each answer's call by the answer's line, the calls still out of the turn that
 *  runs now, and the calls Briefy's own card asks leave for — by their ids, as the card names them: a call asking is
 *  waiting on you, not running (A7). */
export type CallPlan = { readonly answers: ReadonlyMap<number, Answer>; readonly callOf: ReadonlyMap<number, Call>; readonly out: ReadonlySet<number>; readonly asking: ReadonlySet<string> };

/** What a call plan is read off: the lines, the turn that runs now, and the cards open. */
type Plain = { readonly lines: readonly Keyed[]; readonly busy: boolean; readonly turn: string | null; readonly questions: readonly { readonly taskId?: string; readonly callId?: string }[] };

/** Read off the lines once a transcript. A call is out while its own turn runs and no answer to it has come: one of a
 *  turn that ended unanswered — stopped, failed, its answer drained away — is never out again, though a later turn has
 *  no line of yours (the daemon's news, a quiet command). */
export const callPlan = ({ lines, busy, turn, questions }: Plain): CallPlan => {
  const answers = new Map<number, Answer>();
  const callOf = new Map<number, Call>();
  const waiting = new Map<string, Call[]>();
  for (const l of lines) {
    if (l.kind === 'call') waiting.set(l.callId, [...(waiting.get(l.callId) ?? []), l]);
    else if (l.kind === 'result') {
      const call = waiting.get(l.callId)?.pop();
      if (call !== undefined) {
        answers.set(call.seq, l);
        callOf.set(l.seq, call);
      }
    }
  }
  const out = new Set([...waiting.values()].flat().filter((call) => busy && call.turnId === turn).map((call) => call.seq));
  return { answers, callOf, out, asking: new Set(questions.flatMap((q) => (q.taskId === undefined && q.callId !== undefined ? [q.callId] : []))) };
};

const WAITING = 'waiting on you';

/** `⎿  ✳ planning the next steps  4s` — the call out, in the busy ink, ticking where its duration will land; held by its
 *  own card, it says it waits on you, as a running task's row does (A7). */
const outRow = (l: Call, o: { readonly now: number; readonly width: number; readonly ink: Ink; readonly asking: boolean; readonly alive: boolean }): Row =>
  // A card holds it: nothing moves on a row that waits on you (both reference CLIs still their spinner under a dialog).
  result([movingStar('busy', { now: o.now, alive: o.alive && !o.asking }), p(' '), c('t2', o.asking ? WAITING : (l.step ?? 'running'))], [movingClock(o.ink, { from: l.at, short: true }, { now: o.now, alive: o.alive })], o.width);

const SECOND_MS = 1000;

/** What moves a memoised transcript while a call is out: the clock's second, so its row ticks once a second and an
 *  idle transcript is never re-wrapped for a tick (`live-fact.ts liveKeyOf`). */
export const outKeyOf = (screen: Plain, now: number): string => (screen.busy && callPlan(screen).out.size > 0 ? String(Math.floor(now / SECOND_MS)) : '');

/** The two columns before a call's words: its dot and a space. */
const DOT = 2;
/** **A call's row is its own words** (the owner, 2026-12-16: "A wall of raw commands. Long greps fill the screen. Show one
 *  short plain line for each, with the command one key away"): the words its tool says it in (`doing-words.ts
 *  callDoing`) — `running tests`, `merging g10` — or, with none, its name and what it was given. What it was given no
 *  longer runs on after them: a grep's every flag wrapped down the screen. */
const sentenceOf = (l: Call): string => {
  const doing = (l.doing ?? '').trim();
  return doing === '' ? `${l.name} ${l.arg}`.trim() : doing;
};

/** What the call was given where its words leave it out — a command's own bytes, a page's goal — one press away under
 *  its row, the way a worker's pane keeps a command behind its row (`tool-rows.ts`); '' where its words say it. */
const givenOf = (l: Call): string => {
  const arg = l.arg.trim();
  return (l.doing ?? '').trim() === '' || sentenceOf(l).includes(arg) ? '' : arg;
};

/** The fold of what a call was given, keyed by the call's line: ids repeat, every `!` line's call is `shell`. */
export const givenId = (l: Call): string => `given:${String(l.seq)}`;

/** `Merged g125 → main` — the sentence in the call's tense, its verb bold and bright, the rest in the text step. */
const phrased = (sentence: string): readonly Cell[] => {
  const [verb = '', ...rest] = sentence.split(' ');
  return [bold(c('t1', capital(verb))), ...(rest.length === 0 ? [] : [c('t2', ` ${rest.join(' ')}`)])];
};

/** The call's one row: the dot, the sentence cut at a word to leave its fold's mark and the completed call's duration. */
const headingRow = (glyph: Cell, sentence: string, o: { readonly width: number; readonly mark: string; readonly right?: string }): Row => {
  const right = o.right ?? '';
  const b = build('base').cell(glyph).put('plain', ' ').putAll(phrased(clipWords(sentence, Math.max(1, o.width - DOT - widthOf(o.mark) - (right === '' ? 0 : widthOf(right) + 1))))).put('t4', o.mark);
  return right === '' ? b.row() : b.endAt(o.width, 't3', right).row();
};

/** **An action of the front, as a worker's call reads** (the design, 2026-10-22; the reference CLIs' tense and dot):
 *  `⏺ Merging g125` in the working hue while it is out, its clock at the right; `⏺ Merged g125  31s` once back, the dot
 *  green or red; and its answer under it on the `⎿`. What it was given, where its words leave it out, waits behind `▸`
 *  on the row — a press opens it under the row (`open`). */
export const actionRows = (l: Call, o: { readonly answer: Answer | undefined; readonly out: boolean; readonly asking: boolean; readonly now: number | null; readonly width: number; readonly alive?: boolean; readonly open?: boolean }): readonly Row[] => {
  const given = givenOf(l);
  const open = given !== '' && o.open === true;
  const mark = given === '' ? '' : ` ${open ? GLYPHS.open : GLYPHS.fold}`;
  const top = o.answer === undefined ? outTop(l, { ...o, mark }) : answeredTop(l, o.answer, { width: o.width, mark });
  const head = given === '' ? top : owned(top, { kind: 'call', id: givenId(l), open });
  return [head, ...(open ? wrapRuns([c('t3', given)], Math.max(1, o.width - DOT)).map((cells) => build('base').pad(DOT).putAll(cells).row()) : []), ...underOf(l, o)];
};

/** Under a call's row: its answer once back, else — while it is out — what it is on and its clock. */
const underOf = (l: Call, o: { readonly answer: Answer | undefined; readonly out: boolean; readonly asking: boolean; readonly now: number | null; readonly width: number; readonly alive?: boolean }): readonly Row[] => {
  if (o.answer !== undefined) return resultRows(counted(o.answer.fact, o.answer.failed === true ? 'fail' : 't3'), [], o.width);
  return o.out && o.now !== null ? [outRow(l, { now: o.now, width: o.width, ink: 't3', asking: o.asking, alive: o.alive === true })] : [];
};

/** A call not back: its dot blinks while it is out, as a worker's call does (the reference CLI's 600 ms), until it
 *  settles green or red. */
const outTop = (l: Call, o: { readonly out: boolean; readonly now: number | null; readonly width: number; readonly alive?: boolean; readonly mark: string }): Row =>
  headingRow(movingBlink('busy', GLYPHS.tool, { now: o.now ?? 0, alive: o.alive === true && o.now !== null && o.out }), sentenceOf(l), o);

/** A call back: its sentence past, the dot green or red, its time at the right. What the call did where that differs
 *  from what it was asked (`state.ts`): a push where a pull request was asked for. */
const answeredTop = (l: Call, answer: Answer, o: { readonly width: number; readonly mark: string }): Row => {
  const failed = answer.failed === true;
  return headingRow(c(failed ? 'fail' : 'ok', GLYPHS.tool), answer.did ?? (failed ? (answer.refused === true ? undefined : l.undone) ?? notDoneOf(sentenceOf(l)) : pastOf(sentenceOf(l))), { ...o, right: took(answer.ms) });
};

/** **A run of the front's look-ups is one line** (the design, 2026-10-22: `Read the board and g125's checks · 2 lookups
 *  1.2s ▸`, dim and past once back, as a worker's run of reading is): while one is out, `⏺ Reading g125.md…` in the
 *  working hue; a press opens it to its calls, under the same line with `▾`. */
export const lookRunRows = (run: readonly Call[], o: { readonly plan: CallPlan; readonly now: number | null; readonly width: number; readonly open: boolean; readonly id: string; readonly alive?: boolean; /** Whether a call's own fold is open, once the run is. */ readonly given?: (l: Call) => boolean }): readonly Row[] => {
  const out = run.find((l) => o.plan.out.has(l.seq));
  const count = run.length > 1 ? ` · ${String(run.length)} lookups` : '';
  const hit = { kind: 'call' as const, id: o.id, open: o.open, next: !o.open };
  if (out !== undefined && !o.open) return [owned(build('base').cell(movingBlink('busy', GLYPHS.tool, { now: o.now ?? 0, alive: o.alive === true && o.now !== null })).put('plain', ' ').putAll(phrased(clipWords(`${sentenceOf(out)}…${count}`, Math.max(1, o.width - DOT)))).row(), hit)];
  return doneLookRows(run, { ...o, count, hit });
};

/** A run of look-ups back: its dim past line, the errors a failed look gave under it, and opened, its calls. */
const doneLookRows = (run: readonly Call[], o: { readonly plan: CallPlan; readonly now: number | null; readonly width: number; readonly open: boolean; readonly count: string; readonly hit: Extract<RowHit, { kind: 'call' }>; readonly alive?: boolean; readonly given?: (l: Call) => boolean }): readonly Row[] => {
  const { count, hit } = o;
  const ms = run.reduce((n, l) => n + (o.plan.answers.get(l.seq)?.ms ?? 0), 0);
  // Its time and fold mark run on after the words: nothing in the transcript is set against its right edge (B8).
  const tail = ` · ${took(ms)} ${o.open ? GLYPHS.open : GLYPHS.fold}`;
  const line = build('base').pad(DOT).put('t3', clipWords(`${capital(joinedSaid(run.map((l) => pastOf(sentenceOf(l)))))}${count}`, Math.max(1, o.width - DOT - tail.length))).put('t3', tail).row();
  // A look that failed says why under the line even folded (the reference CLI's group keeps its errors).
  const errors = run.flatMap((l) => { const a = o.plan.answers.get(l.seq); return a?.failed === true ? resultRows(counted(a.fact, 'fail'), [], o.width) : []; });
  if (!o.open) return [owned(line, hit), ...errors];
  return [owned(line, hit), ...run.flatMap((l) => actionRows(l, { answer: o.plan.answers.get(l.seq), out: o.plan.out.has(l.seq), asking: o.plan.asking.has(l.callId), now: o.now, width: o.width, ...(o.alive === undefined ? {} : { alive: o.alive }), open: o.given?.(l) === true }))];
};
/** Sentences said once each, those with one verb said as one — `read the board and g125.md`, `read a, b and c` — and
 *  the rest after a comma. */
const joinedSaid = (sentences: readonly string[]): string => {
  const byVerb = new Map<string, string[]>();
  for (const s of new Set(sentences)) {
    const [verb = '', ...rest] = s.split(' ');
    byVerb.set(verb, [...(byVerb.get(verb) ?? []), rest.join(' ')]);
  }
  return [...byVerb.entries()].map(([verb, things]) => `${verb} ${things.length === 1 ? (things[0] ?? '') : `${things.slice(0, -1).join(', ')} and ${things.at(-1) ?? ''}`}`.trim()).join(', ');
};

/** **Runs of the front's look-ups** (the design, 2026-10-22): each run of calls that only look, in one turn, by the line it
 *  starts on — the rest of the run draw nothing where they stand. Anything else said or done ends a run; an answer under
 *  its call does not. */
export const lookRuns = (lines: readonly Keyed[]): { readonly at: ReadonlyMap<number, readonly Call[]>; readonly inside: ReadonlySet<number> } => {
  const runs = new Map<number, Call[]>();
  let at = -1;
  for (const [n, l] of lines.entries()) {
    if (l.kind === 'result') continue;
    const prev = runs.get(at);
    if (l.kind === 'call' && l.look === true && prev !== undefined && prev[0]?.turnId === l.turnId) prev.push(l);
    else if (l.kind === 'call' && l.look === true) {
      at = n;
      runs.set(n, [l]);
    } else at = -1;
  }
  return { at: runs, inside: new Set([...runs.values()].flatMap((run) => run.slice(1).map((l) => l.seq))) };
};

