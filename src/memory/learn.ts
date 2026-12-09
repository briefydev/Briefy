// What a finished task leaves in memory (R16, row 52): its lessons in their one shape and their tier, its measured
// decisions, and what its brief's facts did for it. The curator's `ingest` hands this its own writers — this
// repo's — so the curator stays the one writer and its duplicate check runs on every line.
import type { EventBus } from '../core/events.js';
import type { Report } from '../workers/report.js';
import type { Curator } from './curator.js';
import { measured, splitWhy, taskLocal, type ProposalInput } from './kinds.js';
import { anchorsOf } from './anchors.js';
import { libTags, shapedLesson, toolsHere } from './lesson.js';
import { taskMemoryContext, type Store } from './store.js';
import { byUse } from './use.js';

type Propose = Curator['propose'];
type Kept = ReturnType<Propose>;

type Learn = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly repo: string;
  readonly source: string;
  readonly taskId: string;
  /** The curator's repo-local writer: repeated wording cannot authorize global promotion. */
  readonly here: Propose;
  /** The files a text names, read the curator's way (`curator.ts names`). */
  readonly files: (text: string) => ReadonlySet<string>;
};

const count = (results: readonly Kept[]): number => results.filter((r) => r.ok && r.value.kept).length;

/** A fact needs a number where a report may say none (S80): one from a report that left its confidence out is kept
 *  as unsure, the 0.5 the report itself was once given — the report says unknown, the fact's scoring is unchanged. */
const UNSURE = 0.5;
const factConfidence = (report: Report): number => report.confidence ?? UNSURE;

/** Shaped worker candidates stay repo-local. Tool/file tags describe applicability, not independent verification. */
const lessonsOf = (report: Report, o: Learn): readonly Kept[] => {
  const scanned = o.store.byKind('project', o.repo);
  const tools = toolsHere(scanned.ok ? scanned.value : []);
  return report.lessons
    .filter((l) => !taskLocal(l))
    .flatMap((l) => shapedLesson(l) ?? [])
    .map((text) => {
      const named = o.files(text);
      const libs = named.size === 0 ? libTags(text, tools) : [];
      // Kept with the files its task changed: it lives until one of them changes once the task lands (`anchors.ts`).
      const files = anchorsOf(named, report.changes);
      const lesson = { text, kind: 'project', tags: [...libs, ...files], source: o.source, provenance: 'worker', confidence: factConfidence(report), why: '' } satisfies ProposalInput;
      // Matching wording in another repo is not independent evidence or compatible reuse conditions.
      return o.here(lesson);
    });
};

/** What a report's lessons and decisions left in memory, counted for the result card ("kept: 2 facts, 1 decision",
 *  A7). What the worker said about its own task stays on its report (T68 row 1): a "did not…" or "per instruction…"
 *  line is never project memory, and a decision without numbers in its because is this task's choice, not the
 *  repo's — the report's `decisions` block already carries it, and nothing carries it into another brief. */
export const learnFrom = (report: Report, o: Learn): { readonly facts: number; readonly decisions: number } => {
  const lessons = lessonsOf(report, o);
  const { goalId = null } = taskMemoryContext(o.store, o.repo, o.taskId);
  const goal = goalId === null ? [] : [`goal:${goalId}`];
  const decisions = report.decisions
    .filter((d) => !taskLocal(d) && measured(splitWhy(d).why))
    .map((d) => o.here({ ...splitWhy(d), kind: 'decision', tags: [...goal, ...anchorsOf(o.files(d), report.changes)], source: o.source, provenance: 'worker', confidence: factConfidence(report) }));
  // The facts the brief showed it, by id: used ones live on, wrong ones are shortened or said (`use.ts`).
  byUse(o.store, o.bus, report, { repo: o.repo, source: o.source, taskId: o.taskId, now: Date.now() });
  return { facts: count(lessons), decisions: count(decisions) };
};
