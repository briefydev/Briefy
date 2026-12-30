// Two sessions compared (T7, D13): the recording the user made, and the replay of it against the new build, read
// with the same eye (`session-read.ts`) and set side by side moment by moment. What differs is a diff — the route
// after a step, a line of the page gone or changed, a console error that was not there, a request answered
// otherwise, the pixels — each said once, at the first step it was seen at: a label changed on load is one diff,
// not one per step after it. Nothing here is a model's word; a diff is a fact the developer reads.
import { uniqueBy } from '../core/unique.js';
import { alike } from '../core/words.js';
import type { Moment, Session } from './session-read.js';

/** One difference: at which step (0 is the page as it loaded), of what kind, what the recording had, what the
 *  replay has. */
export type Diff = { readonly at: number; readonly kind: 'dom' | 'route' | 'console' | 'network' | 'pixels'; readonly before: string; readonly after: string; /** A console line's characters the page cut, said and never compared. */ readonly cut?: number };

const NETWORK_LINE = /^(\S+ \S+) → (.+)$/u;
const FAILED = 'failed';
const CLIENT_ERROR = 400;
/** A gone line and a new one are the same line changed when they share this much: half their words. */
const ALIKE = 0.5;

const counted = (lines: readonly string[]): Map<string, number> => {
  const m = new Map<string, number>();
  for (const l of lines) m.set(l, (m.get(l) ?? 0) + 1);
  return m;
};
/** The lines in `a` and not in `b`, as many times as the count differs. */
const only = (a: readonly string[], b: readonly string[]): readonly string[] => {
  const inB = counted(b);
  const out: string[] = [];
  for (const [line, n] of counted(a)) for (let i = 0; i < n - (inB.get(line) ?? 0); i += 1) out.push(line);
  return out;
};

/** The lines of the page: a line gone paired with the new line most like it — a label changed — else gone
 *  alone; a new line nobody's alone. */
const domDiffs = (at: number, before: readonly string[], after: readonly string[]): Diff[] => {
  const gone = only(before, after);
  const fresh = [...only(after, before)];
  const out: Diff[] = [];
  for (const g of gone) {
    let best = -1;
    let score = ALIKE;
    fresh.forEach((f, i) => {
      const s = alike(g, f);
      if (s >= score) {
        score = s;
        best = i;
      }
    });
    const paired = best < 0 ? '' : (fresh.splice(best, 1)[0] ?? '');
    out.push({ at, kind: 'dom', before: g, after: paired });
  }
  return [...out, ...fresh.map((f) => ({ at, kind: 'dom' as const, before: '', after: f }))];
};

/** A request as its key and its answer. */
const request = (line: string): { readonly key: string; readonly status: string } | null => {
  const m = NETWORK_LINE.exec(line);
  return m?.[1] === undefined || m[2] === undefined ? null : { key: m[1], status: m[2] };
};
const bad = (status: string): boolean => status === FAILED || Number(status) >= CLIENT_ERROR;
/** Requests: the same request answered otherwise, or a new one that failed. */
const networkDiffs = (at: number, before: readonly string[], after: readonly string[]): Diff[] => {
  const was = new Map(before.map(request).flatMap((r) => (r === null ? [] : [[r.key, r.status] as const])));
  const out: Diff[] = [];
  for (const line of after) {
    const r = request(line);
    if (r === null) continue;
    const status = was.get(r.key);
    if (status === undefined ? bad(r.status) : status !== r.status) out.push({ at, kind: 'network', before: status === undefined ? '' : `${r.key} → ${status}`, after: line });
  }
  return out;
};

/** What one moment of the replay says against the recording's. The lines only where both sides had settled:
 *  a person who clicked on before the page answered left lines that are not the answer. */
const momentDiffs = (at: number, a: Moment, b: Moment, o: { readonly consoleBefore: ReadonlySet<string> }): Diff[] => [
  ...(a.route === b.route ? [] : [{ at, kind: 'route' as const, before: a.route, after: b.route }]),
  ...(a.settled && b.settled ? domDiffs(at, a.lines, b.lines) : []),
  ...b.console.filter((l) => !o.consoleBefore.has(l)).map((l) => { const cut = b.consoleCut?.[l]; return { at, kind: 'console' as const, before: '', after: l, ...(cut === undefined ? {} : { cut }) }; }),
  ...networkDiffs(at, a.network, b.network),
];

/** Each diff once: the same change seen at a later step is the same diff. */
const once = (diffs: readonly Diff[]): readonly Diff[] => uniqueBy(diffs, (d) => `${d.kind}|${d.before}|${d.after}`);

/** The replay against the recording, over the moments both have: the diffs, each once. A console line the
 *  recording had anywhere is known and never a diff. */
export const diffSessions = (recorded: Session, replayed: Session): readonly Diff[] => {
  const consoleBefore = new Set(recorded.moments.flatMap((m) => m.console));
  const n = Math.min(recorded.moments.length, replayed.moments.length);
  const diffs: Diff[] = [];
  for (let at = 0; at < n; at += 1) {
    const a = recorded.moments[at];
    const b = replayed.moments[at];
    if (a !== undefined && b !== undefined) diffs.push(...momentDiffs(at, a, b, { consoleBefore }));
  }
  return once(diffs);
};

/** A diff, said in one line. */
export const diffSaid = (d: Diff): string => `step ${String(d.at)} ${d.kind}: ${d.before === '' ? '' : `− ${d.before} `}${d.after === '' ? '' : `+ ${d.after}${d.cut === undefined ? '' : `… (+${String(d.cut)} characters)`}`}`.trim();
