// Memory → prefix segments (R15, §7): the same compiled text feeds the front prefix, every worker's brief,
// and the rules files a worktree gets at spawn (src/workers/rules-files.ts) — never typed twice.
import { assembleBrief, type Assembled, type Item, type SegmentSpec } from '../core/brief.js';
import { BRIEF } from '../core/budgets.js';
import { dismissed, IMPORTED, type MemoryKind } from './kinds.js';
import { taskMemoryContext, type Memory, type Store } from './store.js';
import { newerNote, newerOf, type Newer } from './newer.js';
import { COAUTHOR_OFF } from '../core/prefer.js';
import { settingIn } from '../core/setting.js';
import { applicableMemory, memoryGoalOf, type MemoryContext } from './store-memories.js';

export type Compiled = {
  readonly rules: string;
  readonly card: string;
  readonly feedback: string;
  readonly profile: string;
  /** What did not fit its cap, by segment — `rules`, `card`, `feedback`, `profile` — in the words it was filed in
   *  (A3). A count says a fact was lost; only the text says *which*, and without that a dropped rule reads exactly
   *  like an obeyed one. `/memory` names the rules and, since row 53, the feedback. */
  readonly dropped: Readonly<Record<string, readonly string[]>>;
};

/** A fact's handle in a worker's brief, the one `workers/report.ts factId` reads back — not `rules.ts memoryRef`, which
 *  is the person's. */
const briefRef = (id: number): string => `#${String(id)}`;

/** A recalled fact as a worker's brief prints it (row 52): its id in front, the handle the report's `facts_used` and
 *  `facts_wrong` name it by. One spelling for the card, the task rules and the spec's notes. */
export const cited = (m: Pick<Memory, 'id' | 'text'> & Partial<Pick<Memory, 'tags'>>): string => {
  const goalId = memoryGoalOf({ tags: m.tags ?? [] });
  return `${briefRef(m.id)} ${m.text}${goalId === null ? '' : ` (applies to goal ${goalId})`}`;
};

/** How the card is said and where it applies: only an explicitly supplied goal admits that goal's facts. */
type Say = { readonly cite?: boolean; readonly goalId?: string | null };

/** A decision's line on the card, and in a one-call review's ask (T27): the same words wherever a reviewer reads it. */
export const decidedLine = (m: Pick<Memory, 'text' | 'why'>): string => `decided: ${m.text}${m.why === '' ? '' : ` — why: ${m.why}`}`;

/** A row as its segment says it: a decision travels with its reason (pain 3), so nobody re-litigates it. */
const said = (m: Memory): string => (m.kind === 'decision' ? decidedLine(m) : m.text);

/** Each row's line, and — on an older one a later row says otherwise — which says what instead (task row 76). */
const items = (memories: readonly Memory[], say: Say, newer: ReadonlyMap<number, Newer>): Item[] =>
  memories.map((m, i) => {
    const n = newer.get(m.id);
    const line = say.cite === true ? cited({ ...m, text: said(m) }) : said(m);
    return { text: `- ${line}${n === undefined ? '' : ` (${newerNote(n, { cite: say.cite === true ? briefRef : null })})`}`, priority: i };
  });

const imported = (m: Memory): boolean => m.source.startsWith(IMPORTED);

/** A kind's live facts, the last ranked highest: a segment keeps its newest first when its cap is full. **What you said
 *  yourself outranks what `/import` read off your CLIs** (task row 52): an import is newer than every line you typed,
 *  and sixty imported notes took the feedback cap and dropped your own words from every brief. Imported facts go
 *  below yours; each keeps its own order. A dismissed review finding goes between: 32 of them took the same cap and
 *  dropped the one line the owner had typed (2026-11-24). */
const read = (store: Store, kind: MemoryKind, context: MemoryContext, seen: Memory[]): Memory[] => {
  const r = store.byKind(kind, context.repo);
  const rows = (r.ok ? r.value : []).filter((m) => applicableMemory(m, context));
  seen.push(...rows);
  const own = rows.filter((m) => !imported(m));
  return [...rows.filter(imported), ...own.filter(dismissed), ...own.filter((m) => !dismissed(m))];
};

/** A segment as assembled, with the lines of it `/import` brought (row 53). */
type Part = { readonly spec: SegmentSpec; readonly made: Assembled; readonly imports: ReadonlySet<string> };

const NONE: ReadonlyMap<number, Newer> = new Map();

/** `newer`: the notes a segment's older lines carry — the card's alone (task row 114). A rule or a feedback line said
 *  otherwise was taken out of its place when it was said (`curator.ts`), so a pair left there is two lines that both
 *  hold: "never edit src/a.ts (a newer line: “b” for “a”)" told an agent that one rule had replaced the other. */
const segment = (name: string, cap: number, memories: readonly Memory[], o: { readonly say?: Say; readonly newer?: ReadonlyMap<number, Newer> } = {}): Part => {
  const say = o.say ?? {};
  const newer = o.newer ?? NONE;
  const spec = { name, cap, items: items(memories, say, newer) };
  return { spec, made: assembleBrief([spec], cap), imports: new Set(items(memories.filter(imported), say, newer).map((i) => i.text)) };
};

/** Worker inferences remain candidates even when their task passed. Only owner-authored decisions are settled card authority. */
const unproven = (store: Store, repo: string): ReadonlySet<number> => {
  const decided = store.byKind('decision', repo);
  if (!decided.ok) return new Set();
  return new Set(decided.value.filter((m) => m.provenance === 'worker').map((m) => m.id));
};

/** The co-author setting, said to every agent: off until the owner turns it on. Id 0 is no row, so nothing to `/forget`. */
const COAUTHOR_OFF_ROW: Memory = { id: 0, at: 0, kind: 'rule', text: COAUTHOR_OFF, tags: [], source: 'setting', provenance: 'user', confidence: 1, expiresAt: null, why: 'your co-author setting', confirmed: 0, repo: null };
/** The co-author setting as a rule, unless it is on or the owner said the same line. */
const coauthorRule = (repo: string, said: readonly Memory[]): readonly Memory[] =>
  settingIn('coauthor', repo)?.value === 'on' || said.some((m) => m.text === COAUTHOR_OFF) ? [] : [COAUTHOR_OFF_ROW];

/** The four prefix segments from memory, each within its R14 cap; nothing is truncated mid-rule. `repo` keeps another
 *  repo's facts out of this one's (A7): its project facts and decisions, and since row 53 a line taught for it. */
const partsOf = (store: Store, repo: string, say: Say, o: { readonly seen?: Memory[]; readonly held?: ReadonlySet<number> } = {}): readonly Part[] => {
  const seen = o.seen ?? [];
  const held = o.held ?? unproven(store, repo);
  const context: MemoryContext = { repo, goalId: say.goalId ?? null, taskGoalOf: (id) => taskMemoryContext(store, repo, id).goalId ?? null };
  const said = read(store, 'rule', context, seen);
  const rules = [...said, ...coauthorRule(repo, said)];
  // A worker's project facts — its lessons, kept until 2026-12-13 — are not the card's (row 52), nor handed at all now.
  // Worker decisions are candidates, not settled instructions (`unproven`).
  const card = [...read(store, 'project', context, seen).filter((m) => m.provenance !== 'worker'), ...read(store, 'decision', context, seen).filter((m) => m.provenance !== 'worker' && !held.has(m.id))];
  return [
    segment('rules', BRIEF.rules, rules),
    segment('card', BRIEF.card, card, { say, newer: newerOf(card) }),
    segment('feedback', BRIEF.feedback, read(store, 'feedback', context, seen)),
    segment('profile', BRIEF.profile, read(store, 'user', context, seen)),
  ];
};

const lost = (p: Part): readonly string[] => p.made.droppedItems[p.spec.name] ?? [];

/** The four segments as every reader is handed them, and what each could not hold. */
/** A compile kept per store, repo and goal while its facts stand (scale step 1, design 4.1): `status` compiled the card again
 *  on every call. It is made again once a fact is written or another process writes the store (`factsMark`), the
 *  co-author setting moves, or the first of the facts it read expires. */
type Kept = { readonly mark: string; readonly basis: string; readonly until: number; readonly compiled: Compiled };
const compiles = new WeakMap<Store, Map<string, Kept>>();

export const compileMemory =(store: Store, repo: string, say: Say = {}): Compiled => {
  const key = `${repo}\0${String(say.cite === true)}\0${say.goalId ?? ''}`;
  const mark = store.factsMark();
  const now = Date.now();
  const mine = compiles.get(store) ?? new Map<string, Kept>();
  compiles.set(store, mine);
  const hit = mine.get(key);
  const held = unproven(store, repo);
  const basis = [settingIn('coauthor', repo)?.value ?? '', ...held].join(',');
  if (hit?.mark === mark && hit.basis === basis && now < hit.until) return hit.compiled;
  const seen: Memory[] = [];
  const parts = partsOf(store, repo, say, { seen, held });
  const text = (name: string): string => parts.find((p) => p.spec.name === name)?.made.text.replace(/^## \w+\n/u, '') ?? '';
  const compiled: Compiled = {
    rules: text('rules'),
    card: text('card'),
    feedback: text('feedback'),
    profile: text('profile'),
    dropped: Object.fromEntries(parts.map((p) => [p.spec.name, lost(p).map((t) => t.replace(/^- /u, ''))])),
  };
  mine.set(key, { mark, basis, until: Math.min(Infinity, ...seen.flatMap((m) => (m.expiresAt === null ? [] : [m.expiresAt]))), compiled });
  return compiled;
};

/** One segment's share of what `/import` kept: how many of its lines the segment holds, and how many fit its cap. */
export type Reach = { readonly segment: string; readonly cap: number; readonly imported: number; readonly fit: number };

/** **How much of an import a brief carries** (row 53): of every imported line this repo sees, segment by segment, how
 *  many fit — off the compile the brief is made from, so the answer and the brief cannot disagree. Sixty imported
 *  notes kept as 51 lines left 10 of them out of every brief, and `/import` said all 51 were kept (2026-10-03). A
 *  segment with no imported line is left out. */
export const importedReach = (store: Store, repo: string): readonly Reach[] =>
  partsOf(store, repo, {}).flatMap((p) => (p.imports.size === 0 ? [] : [{ segment: p.spec.name, cap: p.spec.cap, imported: p.imports.size, fit: p.imports.size - lost(p).filter((t) => p.imports.has(t)).length }]));
