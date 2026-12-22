// Workflow memory that induces itself (T9, D14 "site modules are abstracted and reused across sites"): a goal
// done to the end on two sites is a workflow — the acts the two flows share, in order, with what each site
// called an element as a `find` slot in place of its words — learned by the curator as a memory of its own
// kind the moment the second site's flow is kept, renewed as more sites run it, and offered to the planner on
// a site that has never run the goal: as text among the rules, a candidate plan read against the page, never
// steps run blind. What a site typed is carried only where the goal itself spells it — a password the planner
// had from the store is nobody's to show it on another site — and an act only one site needed is no part of
// the shape. The same on either hands: the flows are keyed by theirs (`drive/flows.ts`), and so is the offer.
import type { FlowKey, GoalFlow } from '../drive/flows.js';
import type { Workflows } from '../drive/keep.js';
import type { PlanStep } from '../drive/plan.js';
import type { Curator } from '../memory/curator.js';
import { workflowSubject } from '../memory/kinds.js';
import { goalKey } from '../memory/store-flows.js';
import type { MemoryStore } from '../memory/store-memories.js';
import { pathOf } from './session-read.js';

/** What a slot says where the sites typed a text the goal does not spell. */
export const FROM_GOAL = 'as the goal says';
/** Between the values a slot lists, one per site. */
const OR = ' | ';
/** Hosts named in the memory's head before it says `…`. */
const SITES_SAID = 4;

/** One step as the sites had it: its verb, what makes it the same act on every site, and per field the values
 *  the sites had — one each, in the order the sites ran it. */
type Shaped = { readonly sign: string; readonly step: string; readonly seen: Readonly<Record<string, readonly string[]>> };
/** A workflow's step: the kept step's shape, its site-specific words as slots. */
type Slot = Readonly<Record<string, unknown>>;
export type Workflow = { readonly goal: string; readonly hands: string; readonly sites: readonly string[]; readonly slots: readonly Slot[] };

/** Not a site's word: the verb itself, a ref (one read's numbering, never in a kept flow), a wait's own pace. */
const NOT_SHAPE: ReadonlySet<string> = new Set(['step', 'ref', 'timeoutMs']);
const ACTS: ReadonlySet<string> = new Set(['click', 'tap', 'hover', 'type', 'key', 'select', 'scroll', 'swipe']);

/** A step's fields as strings: what one site had for each. */
const fieldsOf = (s: PlanStep): Readonly<Record<string, string>> => Object.fromEntries(Object.entries(s).filter(([k, v]) => !NOT_SHAPE.has(k) && v !== undefined).map(([k, v]) => [k, String(v)]));

/** The field beyond the verb that makes a step the act it is: a key's text, a wait's signal, a check's fact, a
 *  scroll's or a swipe's way. An element's words are the site's, and a typed text may be. */
const SIGNED: Readonly<Record<string, string>> = { key: 'text', wait: 'signal', expect: 'fact', scroll: 'dir', swipe: 'dir', dialog: 'answer' };

/** What makes two steps one act. */
const signOf = (s: PlanStep): string => {
  const k = SIGNED[s.step];
  return k === undefined ? s.step : `${s.step} ${fieldsOf(s)[k] ?? ''}`.trim();
};

/** The longest run of acts two flows share, in order, as pairs of indexes — the classic table over the signs;
 *  a flow is twenty-five steps at most. */
const shared = (a: readonly string[], b: readonly string[]): readonly (readonly [number, number])[] => {
  const width = b.length + 1;
  const len = new Array<number>((a.length + 1) * width).fill(0);
  const at = (i: number, j: number): number => len[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i -= 1) for (let j = b.length - 1; j >= 0; j -= 1) len[i * width + j] = a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
  const pairs: (readonly [number, number])[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      pairs.push([i, j]);
      i += 1;
      j += 1;
    } else if (at(i + 1, j) >= at(i, j + 1)) i += 1;
    else j += 1;
  }
  return pairs;
};

const shapeOf = (steps: readonly PlanStep[]): readonly Shaped[] => steps.map((s) => ({ sign: signOf(s), step: s.step, seen: Object.fromEntries(Object.entries(fieldsOf(s)).map(([k, v]) => [k, [v]])) }));

/** One more site's step joined to the shape's: every field with what this site had for it, too. */
const joined = (x: Shaped, s: PlanStep): Shaped => {
  const f = fieldsOf(s);
  const keys = new Set([...Object.keys(x.seen), ...Object.keys(f)]);
  return { ...x, seen: Object.fromEntries([...keys].map((k) => [k, [...(x.seen[k] ?? []), ...(f[k] === undefined ? [] : [f[k]])]])) };
};

/** The shape one more site's flow shares with the shape so far: the acts in the longest run common to both. */
const merged = (shape: readonly Shaped[], steps: readonly PlanStep[]): readonly Shaped[] =>
  shared(
    shape.map((x) => x.sign),
    steps.map(signOf),
  ).flatMap(([i, j]) => {
    const x = shape[i];
    const s = steps[j];
    return x === undefined || s === undefined ? [] : [joined(x, s)];
  });

const distinctOf = (vals: readonly string[]): readonly string[] => [...new Set(vals)];
/** Whether the goal spells a text: the one text a workflow may carry from one site to another. */
const spelt = (goal: string, text: string): boolean => text.trim() !== '' && goal.toLowerCase().includes(text.toLowerCase());

/** A typed text: only what the goal spells, else `as the goal says`; a key's text is in the sign, one on every site. */
const textOf = (distinct: readonly string[], o: { readonly goal: string; readonly step: string }): string => {
  if (o.step !== 'type') return distinct[0] ?? '';
  const said = distinct.filter((t) => spelt(o.goal, t));
  return said.length === 0 ? FROM_GOAL : said.join(OR);
};

/** What the sites had for one field: the distinct values, whether every site had the one, and the goal. */
type Had = { readonly distinct: readonly string[]; readonly same: boolean; readonly one: string; readonly goal: string; readonly step: string };
type Fielded = (had: Had) => readonly [string, unknown] | null;

/** The fields a slot says otherwise than as they were: an element's words are a `find`; a role only where
 *  shared; a URL its path; a count only where shared; a typed text only where the goal spells it. */
const FIELDS: Readonly<Record<string, Fielded>> = {
  name: (h) => ['find', h.distinct.join(OR)],
  role: (h) => (h.same ? ['role', h.one] : null),
  url: (h) => ['path', distinctOf(h.distinct.map(pathOf)).join(OR)],
  n: (h) => (h.same ? ['n', Number(h.one)] : null),
  text: (h) => ['text', textOf(h.distinct, h)],
};

/** One field of a slot: as it was where every site had it the same, the sites' values one each where not — or
 *  as `FIELDS` says. Null for a field the slot does not carry. */
const field = (key: string, vals: readonly string[], o: { readonly sites: number; readonly goal: string; readonly step: string }): readonly [string, unknown] | null => {
  const distinct = distinctOf(vals);
  const same = distinct.length === 1 && vals.length === o.sites;
  const one = distinct[0] ?? '';
  const f = FIELDS[key];
  return f === undefined ? [key, same ? one : distinct.join(OR)] : f({ distinct, same, one, goal: o.goal, step: o.step });
};

/** A slot's fields in one order, whatever order the sites' steps had theirs: the memory's text is the fact, and
 *  the same shape learned twice must read the same to be one. */
const ORDER: readonly string[] = ['role', 'find', 'signal', 'fact', 'text', 'value', 'path', 'n', 'dir'];
const rank = (k: string): number => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);

const slotOf = (x: Shaped, o: { readonly sites: number; readonly goal: string }): Slot => ({
  step: x.step,
  ...Object.fromEntries(
    Object.entries(x.seen)
      .flatMap(([k, vals]) => {
        const f = field(k, vals, { ...o, step: x.step });
        return f === null ? [] : [f];
      })
      .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b)),
  ),
});

/** The goal as the memory's head can carry it: the curly quotes are the head's own marks. */
const plain = (goal: string): string => goal.replace(/[“”]/gu, '"');

/** The workflow a goal's flows share, or null: one site only, or nothing shared that acts. */
export const induced = (key: FlowKey, flows: readonly GoalFlow[]): Workflow | null => {
  const [first, ...rest] = flows;
  if (first === undefined || rest.length === 0) return null;
  const shape = rest.reduce<readonly Shaped[]>((acc, f) => merged(acc, f.steps), shapeOf(first.steps));
  if (!shape.some((x) => ACTS.has(x.step))) return null;
  const sites = flows.map((f) => f.origin);
  return { goal: plain(key.goal), hands: key.hands, sites, slots: shape.map((x) => slotOf(x, { sites: sites.length, goal: key.goal })) };
};

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};

/** The memory's text — one shape, its head what `kinds.ts workflowGoal` reads: the goal, the hands, where it was
 *  learned, then the slots as the planner's own step JSON. */
export const workflowText = (w: Workflow): string => {
  const hosts = w.sites.map(hostOf);
  const said = hosts.length > SITES_SAID ? `${hosts.slice(0, SITES_SAID).join(', ')}, …` : hosts.join(', ');
  return `workflow “${w.goal}” — ${w.hands}, learned on ${String(w.sites.length)} ${w.hands === 'browser' ? 'sites' : 'apps'} (${said}): ${JSON.stringify(w.slots)}`;
};

const HANDS_AT = /” — (\w+), learned/u;

/** The workflows on the store: learned through the curator — the one writer — and read back by kind. */
export const workflowsOn = (o: { readonly store: Pick<MemoryStore, 'byKind'>; readonly curator: Pick<Curator, 'propose'> }): Workflows => ({
  learn: (key, flows) => {
    const w = induced(key, flows);
    if (w === null) return null;
    // A site's workflow is no project's: kept where its kind puts it, and read back by kind alone.
    const r = o.curator.propose({ text: workflowText(w), kind: 'workflow', source: 'workflows', provenance: 'curator', tags: [key.hands, 'workflow'], here: false });
    if (!r.ok) return `the workflow for “${key.goal}” was not kept: ${r.error}`;
    if (!r.value.kept) return null;
    const finds = w.slots.filter((s) => 'find' in s).length;
    return r.value.supersedes === null
      ? `a workflow for “${key.goal}” is learned — ${String(w.slots.length)} steps, ${String(finds)} find slots, from ${String(w.sites.length)} sites`
      : `the workflow for “${key.goal}” is renewed — ${String(w.sites.length)} sites now`;
  },
  offered: (hands, goal) => {
    const rows = o.store.byKind('workflow');
    const key = goalKey(plain(goal));
    return rows.ok ? rows.value.filter((m) => workflowSubject(m.text) === key && HANDS_AT.exec(m.text)?.[1] === hands).map((m) => m.text) : [];
  },
});
