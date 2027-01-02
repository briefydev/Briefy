// The next move under an answer. An offer that asks a question — `Merge into main? [m] · Diff [d]` — is a **decision**,
// drawn as the reference CLIs draw one: a lavender rule over it, the question bold, what it is about dim, then the
// options numbered with their keys in a column, `→` on the one Enter takes, and `Not now  esc` last. An offer that asks
// nothing is a row of chips, three columns apart, each its words and its key. The keys and what they run are
// `offer.ts`'s, unchanged: a chip is still a shortcut to a line, and the decision is the same chips drawn as the
// question they are.
//
// **An offer's letters wait until you step onto it** (`keymap-offer.ts`): the line you type on is yours, so until `↓`
// the card draws no `→`; a decision's numbers work at once, and one quiet line says what they and Enter do from where
// you are. **A letter is drawn only where it works** (`m` under `Merge into main?` would be typed into the box): stepped
// on, or in the dry run, whose letters run at once (`offer.ts offerLettersOf`) — the one reading the keys take. `esc`
// works either way and stays.
import { weighty, type Chip } from '../offer.js';
import { wrapPlain } from '../markdown.js';
import { bold, c, p, row, widthOf, type Cell, type Role, type Row } from '../paint/model.js';
import { redSaid, type RedOnMerge } from '../proved.js';
import type { Keyed } from '../state.js';
import { GLYPH } from '../../core/glyphs.js';
import { plural } from '../../core/words.js';
import { changeCells } from './diff.js';
import type { Peek } from './task-card.js';
import { wrapRuns } from './wrap.js';
import { fitParts, partOf, type Part } from './statement-fit.js';

/** The gutter every block's words sit behind (`conversation.ts INDENT`). */
const INDENT = 2;
/** The columns between an option's words and its key, and between two chips. */
const GAP = 3;
const NOT_NOW = 'Not now';
const ESC = 'esc';
/** The mark on the option Enter takes — the first until ↑/↓ walk it — the reference CLI's own; the rest keep its column. */
const ON = '→ ';
const OFF = '  ';

/** A chip that asks: its words end on a question. */
const asks = (chip: Chip): boolean => chip.label.trimEnd().endsWith('?');

/** The decision an offer is, or null where it asks nothing: its first question, and every chip as an option. */
export const decisionOf = (chips: readonly Chip[]): { readonly question: Chip; readonly options: readonly Chip[] } | null => {
  const question = chips.find(asks);
  return question === undefined ? null : { question, options: [question, ...chips.filter((chip) => chip !== question)] };
};

/** The task a chip's line acts on: `/merge 12` → `12`. */
const TASK_LINE = /^\/[a-z]+ #?(\d+)\b/u;
const taskOfChip = (chip: Chip): string | null => TASK_LINE.exec(chip.line)?.[1] ?? null;

/** The question as the card's title, the task its line acts on named in it: `Merge into main?` on `/merge 12` is
 *  `Merge #12 into main?` — a decision says what it is about. A question of more than one sentence already does: `Your
 *  film is ready — …. Keep it as final?` (`core/made.ts madeAsk`). */
const titleOf = (chip: Chip): string => {
  const id = taskOfChip(chip);
  if (id === null || chip.label.includes('#') || chip.label.includes('. ')) return chip.label;
  const [first = '', ...rest] = chip.label.split(' ');
  const asked = first.endsWith('?');
  return [`${asked ? first.slice(0, -1) : first} #${id}${asked ? '?' : ''}`, ...rest].join(' ');
};

/** An option's words: the chip's last sentence as a deed — `2 findings. Fix them?` → `Fix them`. */
const deedOf = (label: string): string => (label.split('. ').at(-1) ?? label).replace(/\?$/u, '');

const lead = (): Cell => p(' '.repeat(INDENT));
/** The card's columns behind the gutter. */
const roomOf = (width: number): number => Math.max(1, width - INDENT);

/** How to reach a row of chips you are not on, said once and quietly at its end. */
const STEP_ON = '↓ to choose';

/** One option's row: the mark, its number, its words — bold on the one Enter takes — and its key in the column. */
const optionRows = (o: { readonly label: string; /** '' where the letter would only be typed: none drawn. */ readonly key: string; readonly on: boolean }, i: number, layout: { readonly column: number; readonly fit: number }): readonly Row[] => {
  const { on } = o;
  const lines = wrapPlain(o.label, layout.fit);
  return lines.map((text, n) => {
    const words = on ? bold(c('t1', text)) : c('t2', text);
    const prefix = n === 0 ? [c('plan', on ? ON : OFF), c('t3', `${String(i + 1)}. `)] : [p(' '.repeat(ON.length + String(i + 1).length + ON.length))];
    const key = n === lines.length - 1 && o.key !== '' ? [p(' '.repeat(Math.max(1, layout.column - widthOf(text)))), c('t3', o.key)] : [];
    return { ...row('base', [lead(), ...prefix, words, ...key]), role: 'keys' as const };
  });
};

const NUMBERS = new Intl.ListFormat('en-GB');
/** What the keys do from here, under a decision: off it, a number chooses, and a weighty option's only moves onto it
 *  (`keymap-offer.ts numbered`); on an option, its own number or Enter takes it. */
const legendOf = (options: readonly Chip[], on: number | null): string => {
  if (on !== null) return `press ${String(on + 1)} or ↵ to choose · ↑↓ to move`;
  const twice = options.flatMap((chip, i) => (weighty(chip.line) ? [String(i + 1)] : []));
  return `press a number to choose${twice.length === 0 ? '' : `, twice for ${NUMBERS.format(twice)}`}`;
};
/** The legend's rows, blank where the numbers are typed instead: the card keeps its height as you begin a line. */
const legendRows = (legend: string, o: { readonly room: number; readonly numbers: boolean }): readonly Row[] =>
  wrapRuns([c('t4', legend)], Math.max(1, o.room - OFF.length)).map((cells) => ({ ...row('base', o.numbers ? [lead(), p(OFF), ...cells] : []), role: 'legend' as const }));

/** The decision, drawn: a blank row off the answer, the rule, the question, what it is about where that is known, a blank
 *  row, then the options, `Not now` and the line of keys. */
const decisionRows = (d: NonNullable<ReturnType<typeof decisionOf>>, o: { readonly width: number; readonly facts: Facts; readonly on: number | null; readonly letters: boolean; readonly numbers: boolean; readonly room?: number | undefined; readonly open: boolean }): readonly Row[] => {
  const room = roomOf(o.width);
  const options = [...d.options.map((chip) => ({ label: deedOf(chip.label), key: o.letters ? chip.key : '' })), { label: NOT_NOW, key: ESC }];
  const digits = String(options.length).length;
  const column = Math.max(...options.map((x) => widthOf(x.label))) + GAP;
  // The words give way before the keys do: a key cut off a narrow dock is an option nobody can take.
  const fit = Math.max(1, room - ON.length - digits - GAP + 1 - ESC.length - GAP);
  const on = o.on === null ? null : Math.min(o.on, options.length - 1);
  const laid = options.map((x, i) => optionRows({ ...x, on: i === on }, i, { column: Math.min(column, fit + GAP), fit }));
  const air = (): Part => { const blank = { ...row('base', []), role: 'air' as const }; return { role: 'air', rows: [blank], folded: blank }; };
  const rule = { ...row('base', [lead(), c('plan', '─'.repeat(room))]), role: 'air' as const };
  const ask = partOf('ask', [bold(c('plan', titleOf(d.question)))], { room, lead: [lead()] });
  // Why it waits on you, whole and in the daemon's words: the way to land it where the merge is not offered.
  const why = d.question.why === undefined ? [] : [partOf('warns', [c('t3', d.question.why)], { room, lead: [lead()] })];
  const keys = [...laid.map((rows): Part => ({ role: 'keys', rows, folded: rows[0] ?? row('base', []) })), ...legendRows(legendOf(d.options, on), { room, numbers: o.numbers }).map((r): Part => ({ role: 'legend', rows: [r], folded: r }))];
  const joined = o.facts.length === 0 ? [] : wrapRuns(o.facts.filter((f) => f.said.length > 0).flatMap((f, i) => (i === 0 ? f.said : [c('t4', FACT_GAP), ...f.said])), room).map((cells) => ({ ...row('base', [lead(), ...cells]), role: 'plain' as const }));
  const whole = [...air().rows, rule, ...ask.rows, ...joined, ...why.flatMap((x) => x.rows), ...air().rows, ...keys.flatMap((x) => x.rows)];
  const facts = o.facts.map((f) => partOf(f.role, f.apart ?? f.said, { room, lead: [lead()] }));
  return fitParts(whole, [air(), { role: 'air', rows: [rule], folded: rule }, ask, ...facts, ...why, air(), ...keys], { room: o.room, open: o.open });
};

/** The chips that ask nothing, as one row — `Report d   Diff d` — as many whole chips as the row holds. Stepped onto, the
 *  row wears the `→` and its keys the accent; until then the row ends on how to reach it, its keys dim where they work
 *  (the dry run) and not drawn where they would only be typed. */
const chipsRows = (chips: readonly Chip[], o: { readonly width: number; readonly on: boolean; readonly letters: boolean }): readonly Row[] => {
  const said = chips.flatMap((chip, i) => [...(i === 0 ? [] : [p(' '.repeat(GAP))]), c('t2', chip.label), ...(o.letters ? [p(' '), c(o.on ? 'accent' : 't3', chip.key)] : [])]);
  const cells = o.on ? said : [...said, p(' '.repeat(GAP)), c('t4', STEP_ON)];
  // Why the work waits, whole, above moves that ask nothing: where no merge is offered, it is the way on (a conflict of yours).
  const why = chips.find((chip) => chip.why !== undefined)?.why;
  const reason = why === undefined ? [] : wrapRuns([c('t3', why)], roomOf(o.width)).map((line) => row('base', [lead(), ...line]));
  return [...reason, ...wrapRuns(cells, roomOf(o.width)).map((line, n) => ({ ...row('base', [n === 0 && o.on ? c('plan', ON) : lead(), ...line]), role: 'keys' as const }))];
};

/** What a decision is about, part by part — each part's cells, said whole or not at all, with what it is to the reader;
 *  `apart`, its words where it stands on its own row rather than in the one sentence. */
type Fact = { readonly role: Role; readonly said: readonly Cell[]; readonly apart?: readonly Cell[] };
type Facts = readonly Fact[];
const FACT_GAP = ' · ';

/** The latest verdict on a task's review, in the review row's own words (`forms.ts reviewed`: `no blockers`, `2
 *  must-fix → #9 takes them`); null until one lands — a review still reading says nothing here. */
const verdictOf = (lines: readonly Keyed[], taskId: string): { readonly said: string; readonly clear: boolean; readonly unasked?: { readonly said: string; readonly rest: string } | undefined } | null => {
  const said = lines.findLast((l) => l.kind === 'pair' && l.verb === 'review' && l.task === taskId && l.result !== '');
  return said?.kind === 'pair' ? { said: said.result, clear: said.clear === true, unasked: said.unasked } : null;
};

/** What its merge would meet, where the daemon said anything. */
const conflictFacts = (peek: Peek | null): Facts => (peek?.conflicts === undefined || peek.conflicts === '' ? [] : [{ role: 'warns', said: [c('warn', peek.conflicts)] }]);

/** **What a decision about a task is about** (the design of 2026-10-22: `42 files · +1029 −274 · review ✓ no blockers`):
 *  its change where the client has read it (`Peek`), counted as the diff pane counts it, then what its merge would meet in
 *  the daemon's words (`land-fix.ts conflictsAhead`), then the checks its merge found red — before the review, whose tick must not read as the whole verdict — then its review's where one landed. Each is the event's own words (R29); what was not read is not said. */
/** The review's verdict; the change nobody asked for is said in its sentence, and on a row of its own where the card folds. */
const reviewFacts = (verdict: ReturnType<typeof verdictOf>): Facts => {
  if (verdict === null) return [];
  const sign = verdict.clear ? GLYPH.ready : GLYPH.failed;
  const said = [c('t3', `review ${sign} ${verdict.said}`)];
  return verdict.unasked === undefined ? [{ role: 'plain', said }] : [{ role: 'warns', said, apart: [c('warn', verdict.unasked.said)] }, { role: 'plain', said: [], apart: [c('t3', `review ${sign} ${verdict.unasked.rest}`)] }];
};

const factsOf = (question: Chip, o: { readonly peeks: (taskId: string) => Peek | null; readonly lines: readonly Keyed[]; readonly redOnMerge?: RedOnMerge | undefined; readonly room: number }): Facts => {
  const id = taskOfChip(question);
  if (id === null) return [];
  const peek = o.peeks(id);
  const verdict = verdictOf(o.lines, id);
  const plain = (cells: readonly Cell[]): Fact => ({ role: 'plain', said: cells });
  const change = peek === null ? [] : [plain(peek.totals === undefined ? [c('t2', plural(peek.files, 'file'))] : changeCells(peek.totals, o.room)), ...(peek.locks === undefined ? [] : [plain([c('t3', peek.locks)])])];
  // Once the daemon has said what `/merge` would meet, a red it knows at these same two commits is in its words: the
  // client's own, kept until the row is checked again, may be of commits that no longer stand.
  const red = peek?.conflicts === undefined ? o.redOnMerge?.[id] : undefined;
  const conflicts = conflictFacts(peek);
  return [...change, ...conflicts, ...(red === undefined ? [] : [{ role: 'warns' as const, said: [c('fail', `checks ${GLYPH.failed} ${redSaid(red)}`)] }]), ...reviewFacts(verdict)];
};

/** The offer under an answer: the decision where it asks one, else its chips; nothing where nothing is offered. */
export const offerRows = (chips: readonly Chip[], o: { readonly width: number; readonly peeks: (taskId: string) => Peek | null; readonly lines: readonly Keyed[]; /** The checks each task's merge found red (`proved.ts`); absent, none. */ readonly redOnMerge?: RedOnMerge; /** The option `→` stands on, or null until you step onto the offer (`offer.ts offerOnOf`). */ readonly on: number | null; /** The letters run now (`offer.ts offerLettersOf`); absent, once stepped on. */ readonly letters?: boolean | undefined; /** The numbers run now (`keymap-offer.ts offerShown`); absent, they do. */ readonly numbers?: boolean | undefined; /** The rows the card has (`statement-fit.ts`); absent, as many as it takes. */ readonly room?: number | undefined; /** Every fold open (`ctrl+o`). */ readonly open?: boolean | undefined }): readonly Row[] => {
  if (chips.length === 0) return [];
  const decision = decisionOf(chips);
  const letters = o.letters ?? o.on !== null;
  // Each row is the offer's, so a toast in the corner stands above it, never over a choice (`cockpit-dock.ts choiceRect`).
  return (decision === null ? chipsRows(chips, { width: o.width, on: o.on !== null, letters }) : decisionRows(decision, { width: o.width, facts: factsOf(decision.question, { ...o, room: roomOf(o.width) }), on: o.on, letters, numbers: o.numbers ?? true, room: o.room, open: o.open === true })).map((r) => ({ ...r, choice: true }));
};
