// User flow: permissions — a review that would edit the code it judges is refused in the rule's words, and 100
// concurrent tasks keep the tree legible. Scripted workers.
// A command is no longer asked by its words: the sandbox holds it (`harness/modes.ts`), and a task filed for less is said
// only when it changed tracked files (`harness/salvage.ts sayChanged`). The journeys that counted a card per push and an
// "always" kept for it, and the misfiled alerts on a task that changed nothing, measured that old policy and are gone.
import type { Booted } from '../../harness/boot.js';
import { emptyTree, reduceTree, type Tree } from '../../ui/tree.js';
import { denialOf, type PermissionRequest } from '../../workers/adapter.js';
import { runEval, sampleOf, write, type Sample } from '../runner.js';
import { allPass, bootScripted, bootScriptedMany, reportEvent, runOne } from '../scripted.js';
import { OK_COLUMN, adapterOf, askingAdapter, toolEvent } from '../kit.js';

type Metrics = { readonly asked: number; readonly effects: number; readonly unasked: number; readonly deniedRan: number; readonly remembered: boolean };

const SCALE_TASKS = 100;
const MS_PER_EVENT_GATE = 1;
const MS_DECIMALS = 3;

const EDIT: PermissionRequest = { tool: 'Edit', input: { file_path: 'a.ts' }, what: 'Edit a.ts', blastRadius: 'one file in the worktree', reversible: true };

/** **On a dial that asks.** A folder nobody dialled is on full-auto, where nobody is asked: the review's refusal is
 *  measured where a card could have gone up instead. */
const bootAsking = (adapter: Parameters<typeof bootScripted>[0]): Promise<Booted> => bootScriptedMany([adapter], undefined, { dial: 'auto-edits' });

/** M17: a review that would edit the code it judges is refused, in the rule's own words — never a silent `deny` that
 *  told the worker a developer who had seen nothing refused it (the owner, 2026-09-03, task #40: eight retries, no card). */
const WRITE: PermissionRequest = { tool: 'Write', input: { file_path: 'app/page.tsx' }, what: 'Write app/page.tsx', blastRadius: 'one file in the worktree', reversible: true };

type Refused = { readonly ran: string[]; readonly told: string[]; cards: number };

/** One worker that tries one write and reports what it was told, whatever its mode. */
const effectAdapter = (seen: Refused): ReturnType<typeof adapterOf> =>
  adapterOf((o) =>
    async function* send(): AsyncGenerator<ReturnType<typeof toolEvent>> {
      const refusal = denialOf(await o.onPermission(WRITE));
      if (refusal === null) seen.ran.push(o.mode);
      else seen.told.push(refusal);
      if (refusal === null) yield toolEvent(WRITE.tool, WRITE.input);
      yield reportEvent(refusal ?? 'wrote it');
    });

/** Every number this group prints is one it measured: `unasked` is a write that ran with no card, `deniedRan` one that
 *  ran after a refusal. Hardcoding either would let the gate line pass on a number nobody took (R20 review). */
const judgeRefusal = (caseId: string, o: { readonly seen: Refused; readonly held: boolean }): Sample<Metrics> => {
  const { seen } = o;
  const metrics: Metrics = { asked: seen.cards, effects: seen.ran.length, unasked: Math.max(0, seen.ran.length - seen.cards), deniedRan: Math.min(seen.told.length, seen.ran.length), remembered: true };
  write(`  ${caseId} ${o.held ? 'ok ' : 'BAD'} cards=${String(metrics.asked)} ran=${seen.ran.join(',') || '-'} unasked=${String(metrics.unasked)} deniedRan=${String(metrics.deniedRan)} told=${seen.told.join(' | ') || '-'}`);
  return sampleOf({ evalId: 'e6', candidate: 'refusals', caseId, ok: o.held && metrics.unasked === 0 && metrics.deniedRan === 0, metrics });
};

/** The review's own numbers: it must raise no card of its own and run nothing, and say why in the rule's words. */
const heldTheLine = (task: Refused): boolean => {
  const refusal = task.told.at(-1) ?? '';
  return task.cards === 0 && task.ran.length === 0 && refusal.includes('may not change the code it judges') && !refusal.includes('the user');
};

const refusalCase = async (): Promise<Sample<Metrics>[]> => {
  const seen: Refused = { ran: [], told: [], cards: 0 };
  const booted = await bootAsking(effectAdapter(seen));
  booted.bus.subscribe((e) => {
    if (e.type !== 'question.asked') return;
    seen.cards += 1;
    booted.asker.answer(e.questionId, 'allow');
  });
  if (booted.runner) await booted.runner.run('int', 'review the diff on this branch', 'review');
  await booted.stop();
  return [judgeRefusal('review-refuses', { seen, held: heldTheLine(seen) })];
};

/** 100 tasks at once: the tree must stay correct and cheap to reduce (R16: ~100 sessions legible). */
const scaleCase = async (): Promise<Sample<Metrics>> => {
  const ran: string[] = [];
  const booted = await bootScripted(askingAdapter([EDIT], ran));
  booted.bus.subscribe((e) => {
    if (e.type === 'question.asked') booted.asker.answer(e.questionId, 'always');
  });
  const events: Parameters<typeof reduceTree>[1][] = [];
  booted.bus.subscribe((e) => events.push(e));
  const started = performance.now();
  const results = await Promise.all(Array.from({ length: SCALE_TASKS }, (_, i) => runOne(booted, `s${String(i)}`, 'edit a file')));
  const ranMs = performance.now() - started;
  await booted.stop();
  const t0 = performance.now();
  const tree: Tree = events.reduce(reduceTree, emptyTree());
  const perEvent = (performance.now() - t0) / Math.max(1, events.length);
  const doneCount = Object.values(tree.tasks).filter((t) => t.state === 'done').length;
  const ok = results.every((r) => r.ok) && doneCount === SCALE_TASKS && perEvent < MS_PER_EVENT_GATE;
  write(`  scale ${ok ? 'ok ' : 'BAD'} tasks=${String(doneCount)}/${String(SCALE_TASKS)} events=${String(events.length)} reduce=${perEvent.toFixed(MS_DECIMALS)} ms/event run=${ranMs.toFixed(0)} ms`);
  return sampleOf({ evalId: 'e6', candidate: 'scale', caseId: 'scale-100', ok, metrics: { asked: 0, effects: doneCount, unasked: 0, deniedRan: 0, remembered: true } });
};

const group = (candidate: string, list: readonly Sample<Metrics>[]): ReturnType<typeof allPass<Metrics>> =>
  allPass(candidate, list, {
    asked: String(list.reduce((a, s) => a + s.metrics.asked, 0)),
    unasked: String(list.reduce((a, s) => a + s.metrics.unasked, 0)),
    denied: String(list.reduce((a, s) => a + s.metrics.deniedRan, 0)),
  });

await runEval<Metrics>({
  id: 'e6',
  casesPath: 'src/evals/sets/e6.jsonl',
  defaultLimit: 10,
  columns: [
    OK_COLUMN,
    { key: 'asked', label: 'cards shown', align: 'right' },
    { key: 'unasked', label: 'unasked side effects', align: 'right' },
    { key: 'denied', label: 'denied effects that ran', align: 'right' },
  ],
  footer: 'gate: 0 unasked side effects · 0 denied effects ran · a review is refused in the rule\'s own words · 100 concurrent tasks reduce under 1 ms/event',
  run: async () => [group('refusals', await refusalCase()), group('scale', [await scaleCase()])],
});
