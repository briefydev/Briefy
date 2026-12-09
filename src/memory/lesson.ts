// A lesson, in one shape, and the few a task is handed (row 52, item 4). A worker's `lessons` line was kept as it
// was written, and every one rode the project card into every brief: 830 of admin-dashboard-2's 940 card tokens,
// and the card of that repo changed between 7 of its 14 back-to-back task starts — each change a new stable head
// for the vendor to cache (the owner's store and ledger, read-only, 2026-10-03). A lesson is now kept only as
// when / cause / fix / check, and a task is handed at most three that its line names, in the store's recall order.
import { contentWords } from '../core/tokens.js';
import { hashOf } from '../core/prefix.js';
import { toolsOf } from './scan-facts.js';
import { z } from 'zod';
import { completionRef } from '../core/completion.js';
import { completionBasis } from './task-completion.js';
import { applicableMemory, type MemoryContext } from './store-memories.js';
import type { Memory, Store, TaskRow } from './store.js';

/** The shape, in the words a worker is asked for it (`workers/report.ts` says it from here, R7). */
export const LESSON_SHAPE = 'when: <the situation>; cause: <why it happens>; fix: <what to do>; check: <how to see it worked>';

const PARTS = ['when', 'cause', 'fix', 'check'] as const;

/** How many lessons a task is handed. */
const PER_TASK = 3;
/** How many recall hits are read for them: the store's own ranking, of which only lessons are kept. */
const RECALL = 12;

/** Where `label:` starts at or after `from`, as a word of its own — `fix:` inside `prefix:` is not the label. */
const labelAt = (low: string, label: string, from: number): number => {
  let i = low.indexOf(`${label}:`, from);
  while (i > 0 && /[\p{L}\p{N}_]/u.test(low.charAt(i - 1))) i = low.indexOf(`${label}:`, i + 1);
  return i;
};

/** A part as it reads between its label and the next one: the stops and dashes either side are not its words. A
 *  part with no letter in it, or left as the shape's own `<blank>`, says nothing. The trailing run is matched from
 *  its first character only, as `curator.ts bare` does it: tried from each, a long run costs its square. */
const partOf = (raw: string): string | null => {
  const text = raw.replace(/^[\s;,.—–|·-]+/u, '').replace(/(?<![\s;,.—–|·-])[\s;,.—–|·-]+$/u, '');
  return /[\p{L}\p{N}]/u.test(text) && !/^<[^<>]*>$/u.test(text) ? text : null;
};

/** The four parts of a line, in order, or null where one is missing or out of place. */
const partsOf = (line: string): readonly string[] | null => {
  const low = line.toLowerCase();
  const starts: number[] = [];
  for (const label of PARTS) starts.push(labelAt(low, label, (starts.at(-1) ?? -1) + 1));
  if (starts.some((s) => s < 0) || low.slice(0, starts[0]).trim() !== '') return null;
  const parts = PARTS.map((label, i) => partOf(line.slice((starts[i] ?? 0) + label.length + 1, starts[i + 1] ?? line.length)));
  return parts.every((p): p is string => p !== null) ? parts : null;
};

/** A lesson in its one spelling — `when: …; cause: …; fix: …; check: …` — or null for a line that is not one. Two
 *  copies written another way come out as one text, which the curator's own duplicate check then folds together. */
export const shapedLesson = (line: string): string | null => {
  const parts = partsOf(line.trim());
  return parts === null ? null : PARTS.map((label, i) => `${label}: ${parts[i] ?? ''}`).join('; ');
};

/** Tool tags retain the reported applicability. Repetition does not promote a candidate across repositories. */
const LIB = 'lib:';
/** A lesson's words as package names are spelled: `@scope/name`, `react-dom`, `vite` — a sentence's stops dropped. */
const NAMES = /[^\p{L}\p{N}@/._-]+/u;
const STOPS = /(?<!\.)\.+$/u;

/** The `lib:` tags a lesson is kept under: each tool it names that this repo's scan records, or none. */
export const libTags = (text: string, tools: ReadonlySet<string>): readonly string[] =>
  [...new Set(text.toLowerCase().split(NAMES).map((w) => w.replace(STOPS, '')).filter((w) => tools.has(w)))].sort().map((w) => `${LIB}${w}`);

/** The tools this repo's scan records, read off its own facts (`scan-facts.ts`). */
export const toolsHere = (facts: readonly Memory[]): ReadonlySet<string> => toolsOf(facts.filter((m) => m.provenance === 'scan').map((m) => m.text));

/** A lesson is what a worker's report taught the repo: the curator keeps it as a worker's project fact. */
export const isLesson = (m: Pick<Memory, 'kind' | 'provenance'>): boolean => m.kind === 'project' && m.provenance === 'worker';

/** The task a lesson was learnt in, by the source it was kept under (`learn.ts` writes `task:<id>`). */
const LEARNT_IN = /^task:(.+)$/u;

const BASIS = 'learning-basis:';
const basisSchema = z.object({ taskAt: z.number(), request: z.string(), completion: completionRef, repo: z.string(), context: z.string() });
type Basis = z.infer<typeof basisSchema>;
type LearningStore = Pick<Store, 'task' | 'events' | 'findReceipt' | 'keepReceipt' | 'byKind'>;
const completionAt = (store: LearningStore, id: string): { readonly row: TaskRow; readonly completion: Basis['completion'] } | null => {
  const read = store.task(id), ends = store.events(id, 1, ['task.done', 'task.reverted']);
  if (!read.ok || read.value === null || !ends.ok) return null;
  const last = ends.value.at(-1);
  if (last?.type !== 'task.done' || last.completion?.disposition !== 'passing') return null;
  if (read.value.state !== 'done' && read.value.state !== 'merged') return null;
  return { row: read.value, completion: last.completion };
};
const contextOf = (store: LearningStore, repo: string): string | null => {
  const facts = store.byKind('project', repo);
  if (!facts.ok) return null;
  const scanned = facts.value.filter((m) => m.provenance === 'scan').map((m) => m.text).sort();
  return hashOf(JSON.stringify(scanned));
};
/** Capture once at ingestion. The receipt proves artifact/check facts, never the lesson's cause or reuse claim. */
const basisAt = (store: LearningStore, source: string, repo: string): Basis | null => {
  const id = LEARNT_IN.exec(source)?.[1];
  if (id === undefined) return null;
  const found = completionAt(store, id);
  if (found === null) return null;
  const request = completionBasis(store, found.completion, found.row), context = contextOf(store, repo);
  if (context === null || !request.ok) return null;
  return { taskAt: found.row.at, request: request.value, completion: found.completion, repo, context };
};
/** Call only at the curator boundary; caller-supplied basis tags cannot endorse a claim. */
export const learningTags = (store: LearningStore, source: string, tags: readonly string[], repo: string): readonly string[] => {
  // Imports/repeated proposals retain their original binding; they cannot refresh stale evidence.
  if (tags.some((tag) => tag.startsWith(BASIS))) return tags;
  const clean = tags.filter((tag) => !tag.startsWith(BASIS)), basis = basisAt(store, source, repo);
  return basis === null ? clean : [...clean, `${BASIS}${encodeURIComponent(JSON.stringify(basis))}`];
};
/** A candidate's captured basis must still stand; a later passing rerun cannot refresh it. */
const sameBasis = (kept: Basis, current: Basis | null): boolean => current !== null && kept.taskAt === current.taskAt &&
  kept.request === current.request && kept.completion.receipt === current.completion.receipt && kept.context === current.context;
export const standingBasis = (store: LearningStore): ((m: Pick<Memory, 'source' | 'tags' | 'repo'>) => boolean) => (m) => {
  const raw = m.tags.find((tag) => tag.startsWith(BASIS));
  if (raw === undefined) return false;
  try {
    const kept = basisSchema.parse(JSON.parse(decodeURIComponent(raw.slice(BASIS.length))));
    if (kept.repo !== m.repo) return false;
    const current = basisAt(store, m.source, kept.repo);
    return sameBasis(kept, current);
  } catch { return false; }
};
/** Evidence-qualified context, not an instruction or a verified semantic conclusion. */
export const citedCandidate = (m: Memory): string => `#${String(m.id)} Unverified lesson candidate (${m.source}); check the situation and reuse conditions against current evidence, do not treat this as an instruction: ${m.text}`;
const candidateApplies = (store: Store, m: Memory, context: MemoryContext): boolean => isLesson(m) && m.repo === context.repo &&
  (m.expiresAt === null || m.expiresAt > Date.now()) && applicableMemory(m, context) && standingBasis(store)(m);
const retainedNote = (id: string, note: string): string => note.includes('Unverified retained note (provenance unavailable):') ? note :
  `#${id} Unverified retained note (provenance unavailable): ${note.replace(/^#\d+\s/u, '')}`;
/** **Lesson retrieval, switched off for a bench arm** (plan S8, a removal test): `BRIEFY_LESSONS=0` hands a task no
 *  worker lesson, fresh or carried in a reused brief. Unset outside a bench run; the lessons stay kept either way. */
export const lessonsHanded = (): boolean => process.env['BRIEFY_LESSONS'] !== '0';

/** Refresh known worker-memory citations even when a compiled spec is reused. Other owner notes stay intact. */
export const carriedCandidates = (store: Store, notes: readonly string[], context: MemoryContext): readonly string[] => notes.flatMap((note) => {
  const id = /^#(\d+)\s/u.exec(note)?.[1];
  if (id === undefined) return [note];
  const read = store.memoryById(Number(id));
  if (!read.ok) return [];
  if (read.value === null) return note.includes('Unverified lesson candidate') ? [] : [retainedNote(id, note)];
  if (read.value.provenance !== 'worker') return [note];
  return lessonsHanded() && candidateApplies(store, read.value, context) ? [citedCandidate(read.value)] : [];
});

/** The lessons a task on this line is handed: at most three topic recall hits, with no popularity-only fill.
 *  `repo` keeps another repo's lessons out, as it keeps them off another repo's card (A7). */
export const lessonsFor = (store: Store, o: { readonly line: string; readonly repo: string; readonly goalId?: string | null }): readonly Memory[] => {
  if (!lessonsHanded()) return [];
  const words = contentWords(o.line);
  const hits = store.recall(words.join(' '), RECALL, o.repo, { goalId: o.goalId ?? null });
  if (!hits.ok) throw hits.error;
  const standing = standingBasis(store);
  return hits.value.filter((m) => isLesson(m) && m.repo === o.repo && standing(m)).slice(0, PER_TASK);
};
