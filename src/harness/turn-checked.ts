// **Done, with what Briefy itself checked** (the win plan's proof section, 2026-12-03): no product shows a harness-run
// receipt beside "done", and one developer found 65-69% of agent "done" claims had no passing test after the last edit.
// So a turn that made or changed something ends with one short line of facts Briefy measured itself — never the
// model's words: the tests run after the last code change and how they ended (the chat's own test line, or the run
// the chat's checked hook made at its end, `providers/`), each file the turn's lines and edits made with its measures (`made-here.ts`),
// a request's named length or shape set against what was made, and an honest "not checked" where code changed and no
// test ran after it. `turn.done` carries it (`receipt`), and the screen draws it under the turn's end.
import { extname } from 'node:path';
import type { EventBus, Stamped } from '../core/events.js';
import { isObject } from '../core/schema.js';
import { madeThisTurn, type MadeFact } from './made-here.js';
import { runsTests } from './spec.js';

/** The extensions of source code. Docs, media, data and settings are not here: a change to them alone is not code. */
const CODE: ReadonlySet<string> = new Set([
  'ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'scala',
  'swift', 'm', 'mm', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'fs', 'vb', 'php', 'ex', 'exs', 'erl', 'zig', 'dart', 'lua', 'clj', 'hs', 'ml', 'sh',
]);
export const isCode = (path: string): boolean => CODE.has(extname(path).slice(1).toLowerCase());

/** The id prefix of the test run Briefy makes itself at a turn's end (the chat's checked hook, `providers/`): never a vendor's. */
export const CHECKED_ID = 'checked-';

/** How the last test run after the last code change ended, with the runner's own count where it printed one total: a count line printed more than once is several runs (cargo's one a test binary, a workspace's one a package), and none of them is the total. */
type Tested = { readonly ok: boolean; readonly count: number | null };
export type Receipt = { readonly codeChanged: boolean; readonly tested: Tested | null; readonly made: readonly MadeFact[] };

/** The line's whole length on the event: a screen clips it to its own width. */
const RECEIPT_CHARS = 400;
const COUNT = { passed: /(?<!\d)(\d+) passed/gu, failed: /(?<!\d)(\d+) failed/gu };
const lastCount = (text: string, by: RegExp): number | null => {
  const counted = text.split('\n').filter((l) => l.match(by) !== null), last = counted.at(-1) ?? '';
  return counted.filter((l) => l.replace(/\d+/gu, '#') === last.replace(/\d+/gu, '#')).length === 1 ? Number.parseInt(last.match(by)?.at(-1) ?? '', 10) : null;
};
const textOf = (output: unknown): string => (typeof output === 'string' ? output : isObject(output) && typeof output['error'] === 'string' ? output['error'] : '');
const failedOutput = (output: unknown): boolean => isObject(output) && 'error' in output;

/** A test run's end, off its result: passed or failed, and the count the runner printed for that. */
const testedOf = (output: unknown): Tested => {
  const ok = !failedOutput(output);
  return { ok, count: lastCount(textOf(output), ok ? COUNT.passed : COUNT.failed) };
};

type Call = { readonly name: string; readonly input: Readonly<Record<string, unknown>> };
const EDIT_TOOLS: ReadonlySet<string> = new Set(['edit', 'edit_file']);
const commandOf = (c: Call): string => (typeof c.input['command'] === 'string' ? c.input['command'] : '');
const pathOf = (c: Call): string => (typeof c.input['path'] === 'string' ? c.input['path'] : '');
/** A shell line that ran tests and waited for them: Briefy's own run, or a line naming a test runner. */
const ranTests = (id: string, c: Call): boolean => c.name === 'shell' && c.input['background'] !== true && (id.startsWith(CHECKED_ID) || runsTests({ name: '', run: commandOf(c) }));

/** **The turn's checks, heard off its own events**: each code change that went through clears what an earlier test
 *  said, and each test run after it says how it ended. `take` ends the watch with what the turn measured. */
type Watch = { readonly calls: Map<string, Call>; codeChanged: boolean; tested: Tested | null };
/** A call's answer: a code change that went through clears the tests, a test run after one says how it ended. */
const answered = (w: Watch, e: Extract<Stamped, { type: 'tool.result' }>): void => {
  const call = w.calls.get(e.callId);
  w.calls.delete(e.callId);
  if (call === undefined) return;
  if (EDIT_TOOLS.has(call.name) && !failedOutput(e.output) && isCode(pathOf(call))) { w.codeChanged = true; w.tested = null; }
  else if (w.codeChanged && ranTests(e.callId, call)) w.tested = testedOf(e.output);
};

export const receiptWatch = (bus: EventBus, turnId: string): { readonly take: () => Receipt; readonly off: () => void } => {
  const w: Watch = { calls: new Map(), codeChanged: false, tested: null };
  const off = bus.subscribe((e: Stamped) => {
    if (e.type === 'tool.called' && e.turnId === turnId) w.calls.set(e.callId, { name: e.name, input: isObject(e.input) ? e.input : {} });
    if (e.type === 'tool.result' && e.turnId === turnId) answered(w, e);
  });
  // A turn that ends in a failure takes nothing: what it measured goes with the watch.
  return { take: () => ({ codeChanged: w.codeChanged, tested: w.tested, made: madeThisTurn(turnId) }), off: () => { off(); madeThisTurn(turnId); } };
};

/** One fact a file, its first word kept: a file made and changed again is still made. */
const byPath = (made: readonly MadeFact[]): readonly MadeFact[] => {
  const files = new Map<string, MadeFact>();
  for (const f of made) {
    const was = files.get(f.path);
    files.set(f.path, was === undefined ? f : { ...f, verb: was.verb === 'made' ? 'made' : f.verb });
  }
  return [...files.values()];
};

/** What a line asked a film or a picture to be: every length in seconds, shape and width it named. A line can ask for
 *  more than one file — "a 20-second video, then trim it to 15 seconds, and a vertical cut" — so a file meets the line
 *  when it matches any of them, and is only said to miss when it matches none: reading the first length alone called a
 *  15 s cut that was asked for "asked 20 s, made 15.0 s" (owner's walk, 2026-12-04). */
type Asked = { readonly seconds: readonly number[]; readonly shapes: readonly NonNullable<Shape>[]; readonly widths: readonly number[] };
type Shape = 'vertical' | 'horizontal' | 'square' | null;
const SECONDS = /(?<![\d.])(\d+(?:\.\d+)?)[\s-]?(s|secs?|seconds?|mins?|minutes?)\b/giu;
const WIDE = /(?<!\d)(\d{3,4})(?: ?(?:px|pixels?))? ?wide\b/giu;
const MINUTE_S = 60;
const SHAPES: readonly (readonly [RegExp, NonNullable<Shape>])[] = [[/\b(?:vertical|portrait)\b/iu, 'vertical'], [/\b(?:horizontal|landscape)\b/iu, 'horizontal'], [/\bsquare\b/iu, 'square']];
/** A path or a file's name is not a length asked for: "trim weather-15s-sound.mp4 to 8 seconds" asks 8 s, and reading
 *  the "15s" in the name said "asked 15 s, made 8.0 s" on the owner's walk (2026-12-04). */
const FILE_END = /\.[a-z0-9]{1,5}[,.;:!?)]*$/iu;
const spoken = (line: string): string => line.split(/\s+/u).filter((w) => !w.includes('/') && !FILE_END.test(w)).join(' ');
const secondsAsked = (line: string): readonly number[] =>
  [...spoken(line).matchAll(SECONDS)].map(([, n, unit]) => Number(n) * (unit?.toLowerCase().startsWith('m') === true ? MINUTE_S : 1));
export const askedOf = (line: string): Asked => ({
  seconds: secondsAsked(line),
  shapes: SHAPES.filter(([named]) => named.test(line)).map(([, shape]) => shape),
  widths: [...line.matchAll(WIDE)].map(([, wide]) => Number(wide)),
});

/** A length off by more than this is not what was asked: half a second, or 5% of a long one. */
const SLACK_S = 0.5;
const SLACK_PART = 0.05;
const MEASURED_S = /(?<![\d.])(\d+(?:\.\d+)?) s\b/u;
const MEASURED_SIZE = /(?<!\d)(\d+)×(\d+)(?!\d)/u;
const shapeOf = (w: number, h: number): Shape => (w === h ? 'square' : h > w ? 'vertical' : 'horizontal');
const either = (named: readonly (string | number)[], unit = ''): string => named.map((n) => `${String(n)}${unit}`).join(' or ');

/** **What was asked and not made**, off the file's own measures: `asked 10 s, made 12.4 s`. */
export const mismatchOf = (asked: Asked, facts: string): readonly string[] => [...lengthMissed(asked, facts), ...sizeMissed(asked, facts)];
const lengthMissed = (asked: Asked, facts: string): readonly string[] => {
  const length = MEASURED_S.exec(facts)?.[1];
  if (asked.seconds.length === 0 || length === undefined) return [];
  const near = (s: number): boolean => Math.abs(Number(length) - s) <= Math.max(SLACK_S, s * SLACK_PART);
  return asked.seconds.some(near) ? [] : [`asked ${either(asked.seconds, ' s')}, made ${length} s`];
};
const sizeMissed = (asked: Asked, facts: string): readonly string[] => {
  const size = MEASURED_SIZE.exec(facts);
  if (size === null) return [];
  const [w, h] = [Number(size[1]), Number(size[2])];
  const shape = shapeOf(w, h);
  return [
    ...(asked.shapes.length > 0 && !asked.shapes.some((s) => s === shape) ? [`asked ${either(asked.shapes)}, made ${String(w)}×${String(h)}`] : []),
    ...(asked.widths.length > 0 && !asked.widths.includes(w) ? [`asked ${either(asked.widths, ' wide')}, made ${String(w)}`] : []),
  ];
};

/** The asks no file the turn made meets: a wide master and a vertical cut asked on one line are each met by their own
 *  file, so neither is said to miss the other's ask. */
const unmet = (asked: Asked, made: readonly string[]): Asked => {
  const meets = (one: Asked): boolean => made.some((facts) => mismatchOf(one, facts).length === 0);
  return {
    seconds: asked.seconds.filter((seconds) => !meets({ seconds: [seconds], shapes: [], widths: [] })),
    shapes: asked.shapes.filter((shape) => !meets({ seconds: [], shapes: [shape], widths: [] })),
    widths: asked.widths.filter((width) => !meets({ seconds: [], shapes: [], widths: [width] })),
  };
};

const testsSaid = (t: Tested): string => {
  const said = t.ok ? 'passed' : 'failed';
  return `tests ${t.count === null ? said : `${String(t.count)} ${said}`}`;
};
const fileSaid = (f: MadeFact): string => `${f.verb} ${f.path} (${f.facts.split(' · ').join(', ')})`;
const MEDIA = /\.(?:mp4|m4v|mov|webm|mkv|avi|mp3|wav|m4a|aac|flac|ogg|opus|aiff?|png|jpe?g|gif|webp|tiff?|bmp|heic)$/iu;

/** **The receipt's one line**, or null where the turn made and changed nothing Briefy saw: what was asked and not made
 *  first, then the tests — or "not checked" — then each file with its measures. */
export const receiptLine = (r: Receipt, line: string): string | null => {
  const files = byPath(r.made);
  if (!r.codeChanged && files.length === 0) return null;
  const media = files.filter((f) => f.verb !== 'moved' && MEDIA.test(f.path));
  const asked = unmet(askedOf(line), media.map((f) => f.facts));
  const missed = media.flatMap((f) => mismatchOf(asked, f.facts).map((m) => `${f.path}: ${m}`));
  const checked = [...(r.tested === null ? [] : [testsSaid(r.tested)]), ...files.map(fileSaid)];
  const parts = [
    ...missed,
    ...(checked.length === 0 ? [] : [`checked: ${checked.join(' · ')}`]),
    ...(r.codeChanged && r.tested === null ? ['not checked: no test ran after the last code change'] : []),
  ];
  const whole = parts.join(' · ');
  return whole.length <= RECEIPT_CHARS ? whole : `${whole.slice(0, RECEIPT_CHARS - 1)}…`;
};

/** The receipt as `turn.done` carries it: absent where there is none, so older readers see the event they knew. */
export const receiptOf = (r: Receipt, line: string): { readonly receipt?: string } => {
  const said = receiptLine(r, line);
  return said === null ? {} : { receipt: said };
};
