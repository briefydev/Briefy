// A task's pane before its worker's first call (S205, the owner's screenshot 21:39): the pane said `nothing yet` for
// the 24 s a start takes on average, while what it was waiting on, what it would build and how it would be judged
// were all known. This is that, in the pane's own grammar: the task's line, the start's steps with their clocks — the
// one under way ticking at the right edge, as a running call's does — the finding the brief carries, and the spec's
// acceptance lines the moment it is written. The worker's first call replaces it (`stream-pane.ts`).
import { parseBriefLine } from '../../core/intent.js';
import { SPEC_PHASES } from '../../core/words.js';
import { parseSpec, splitSpec, WHEN_DONE, WORKER_MARK, type Acceptance } from '../../harness/spec.js';
import { wrapPlain } from '../markdown.js';
import { build, clipWords } from '../paint/lay.js';
import { widthOf, type Ink, type Row } from '../paint/model.js';
import { duration } from '../paint/units.js';
import type { TaskNode } from '../tree.js';
import { GLYPHS, RIGHT } from './parts.js';
import type { Start } from './start-watch.js';
import { runningClock } from './tool-rows.js';

type Step = { readonly word: string; readonly from: number | undefined; readonly detail?: string };

/** The spec's parts said so far, in the order it takes them: `sizing · writing`, the last the one under way. */
const phasesOf = (s: Start): string => SPEC_PHASES.filter((p) => s.phases?.[p] !== undefined).join(' · ');

/** The steps in the order a start takes them. A step no event began, with a later one under way, was skipped. */
const stepsOf = (t: TaskNode, s: Start): readonly Step[] => [
  { word: 'filed', from: s.filed ?? t.startedAt },
  { word: 'queued', from: s.queued, ...(s.why === undefined ? {} : { detail: s.why }) },
  { word: 'writing its spec', from: s.spec, detail: phasesOf(s) },
  // The boot is said only where no warm worker hid it; else the worker is being made from the moment the spec is.
  { word: 'worker starting', from: s.worker ?? s.compiled ?? (s.spec === undefined ? s.slot : undefined), ...(s.workerSaid === undefined ? {} : { detail: s.workerSaid }) },
  { word: 'first step', from: s.started },
];

/** One step's row: `✓` and how long it took, `●` and its clock while it runs, the word alone while it waits. What
 *  the one under way says of itself — its rank and why, the spec's parts, the check of a CLI version new here — is
 *  wrapped whole under it: cut to one row it read `checking Briefy’s controls on codex 0.999.0,…`, without the
 *  `once for this version` that says it will not happen again (walk 2, 2026-11-28). */
type Drawn = { readonly glyph: string; readonly ink: Ink; readonly word: Ink; readonly said: string; readonly time: string; readonly detail: string };

const drawnOf = (steps: readonly Step[], at: number, o: { readonly current: number; readonly now: number }): Drawn => {
  const step = steps[at] ?? { word: '', from: undefined };
  const waits: Omit<Drawn, 'said'> = { glyph: ' ', ink: 't4', word: 't4', time: '', detail: '' };
  if (at > o.current) return { ...waits, said: step.word };
  if (step.from === undefined) return { ...waits, said: `${step.word} · skipped` };
  if (at === o.current) return { glyph: '●', ink: 'busy', word: 't2', said: step.word, time: runningClock(Math.max(0, o.now - step.from), o.now), detail: step.detail ?? '' };
  const end = steps.slice(at + 1).find((later) => later.from !== undefined)?.from ?? step.from;
  return { glyph: GLYPHS.check, ink: 'teal', word: 't3', said: step.word, time: duration(Math.max(0, end - step.from)), detail: '' };
};

/** The columns before a step's word or an acceptance line: the margin, the mark, a space. */
const LEAD = 3;

const stepRows = (d: Drawn, to: number): readonly Row[] => {
  // One column of air between the words and the clock at the right edge.
  const room = Math.max(0, to - widthOf(d.time) - LEAD - 1);
  const b = build('base').put('plain', ' ').put(d.ink, d.glyph).put('plain', ' ').put(d.word, clipWords(d.said, room));
  const row = d.time === '' ? b.row() : b.endAt(to, 't3', d.time).row();
  return [row, ...(d.detail === '' ? [] : wrapPlain(d.detail, Math.max(1, to - LEAD)).map((line) => build('base').put('plain', ' '.repeat(LEAD)).put('t3', line).row()))];
};

/** Text wrapped to the pane under a one-column margin, in one ink. */
const said = (text: string, ink: Ink, to: number): readonly Row[] =>
  wrapPlain(text, Math.max(1, to - 1)).map((line) => build('base').put('plain', ' ').put(ink, line).row());

const BLANK: Row = build('base').row();

/** The finding the brief carries: the task's whole text where its one row at the top was cut, and what it is done
 *  when — the goal's words it was handed among them. */
const findingOf = (task: string, o: { readonly doneWhen: readonly string[]; readonly cut: boolean; readonly to: number }): readonly Row[] => {
  const rows = [...(o.cut ? said(task, 't3', o.to) : []), ...o.doneWhen.flatMap((d) => said(`done when · ${d}`, 't3', o.to))];
  return rows.length === 0 ? [] : [BLANK, ...rows];
};

/** **An acceptance line as it reads.** The owner's Done when is stored under one fixed condition (`doneLines`), so its
 *  own words are the line. A line with a condition of its own says both: drawn by its second half alone it read
 *  `· return 1234 or -5; invalid text throws.` (2026-11-27). The mark a review's copy puts on a worker's line is for
 *  the reviewer (`reviewedSpec`), never the reader. */
const acceptSaid = (a: Acceptance): string => {
  const shall = a.shall.endsWith(WORKER_MARK) ? a.shall.slice(0, -WORKER_MARK.length) : a.shall;
  return a.when === WHEN_DONE ? shall : `when ${a.when}: ${shall}`;
};

/** The spec's acceptance lines, once it is written: a `·` before each, so where one ends and the next begins reads. */
const acceptOf = (brief: string, to: number): readonly Row[] => {
  const accept = parseSpec(brief)?.acceptance ?? [];
  if (accept.length === 0) return [];
  const lines = accept.flatMap((a) => wrapPlain(acceptSaid(a), Math.max(1, to - LEAD)).map((text, i) => build('base').put('plain', ' ').put('t4', i === 0 ? '·' : ' ').put('plain', ' ').put('t3', text).row()));
  return [BLANK, build('base').put('plain', ' ').put('t4', 'accept').row(), ...lines];
};

/** The card: the task's line on one row, so the steps stand where an 80x24 pane still shows them, a blank, the
 *  steps, then the finding and the acceptance lines where there are any. */
export const startCardRows = (i: { readonly task: TaskNode; readonly start: Start; readonly now: number; readonly to?: number; /** What a review is called (`work-title.ts`): `Review · <the work's title>`. */ readonly title?: string }): readonly Row[] => {
  const to = i.to ?? RIGHT;
  const brief = i.start.brief ?? i.task.brief;
  const review = i.task.reviewOf !== null && i.title !== undefined && i.title !== '';
  const { task, doneWhen } = parseBriefLine(splitSpec(brief).line);
  const head = clipWords(review ? (i.title ?? '') : task, Math.max(1, to - 1));
  const steps = review ? begun(stepsOf(i.task, i.start)) : stepsOf(i.task, i.start);
  const current = steps.reduce((last, step, at) => (step.from === undefined ? last : at), 0);
  const rows = steps.flatMap((_, at) => stepRows(drawnOf(steps, at, { current, now: i.now }), to));
  // A review's line is its reviewer's prompt: said by its title above, never laid out under the steps as a finding.
  return [...said(head, 't2', to), BLANK, ...rows, ...(review ? [] : findingOf(task, { doneWhen, cut: head !== task, to })), ...acceptOf(brief, to)];
};

/** **A review's steps are the ones it took.** It is not queued, writes no spec and boots no worker of its own
 *  (`harness/review-session.ts`), so nothing was skipped: its pane read `queued · skipped`, `writing its spec · skipped`,
 *  `worker starting · skipped` over the one step it has (2026-11-27). */
const begun = (steps: readonly Step[]): readonly Step[] => steps.filter((step) => step.from !== undefined);
