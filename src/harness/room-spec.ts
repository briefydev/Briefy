// Tests first, by another model, shown to you as the spec (rooms P4, task row 6; the reference's "tests written first by
// another model, shown to you as the spec"): `/room spec <cli> <prompt>`. Before your CLI sees the prompt, a worker of
// another vendor writes its acceptance tests — P10's tester, on its own brief (`tester.ts`) — in a checkout of its own
// from your branch, and what it wrote is committed there. The tests come to you on a card: the spec. On your word the
// room opens from that commit, its CLI started on your prompt and told which tests to make pass, and its `/done` holds it
// to them: the tester's tests kept whole, the room's own work read from their tip (`verify.ts`, the row's `tested`).
// The tester takes minutes, so the command answers at once and the card comes when the tests are in.
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { AdapterId, WorkerAdapter } from '../workers/adapter.js';
import type { Leased, Pool } from '../workers/pool.js';
import type { Asker } from './ask.js';
import { changedIn } from './changes.js';
import { declaredChecks } from './checks.js';
import { leasedCredit } from './credit.js';
import { identify } from './identity.js';
import { lineOf } from './landing.js';
import { commitLeft, fileRoomTask, roomGit as git } from './room-done.js';
import { repoHead } from './room-race.js';
import { builderNote, runnersIn, testerBrief } from './tester.js';
import { hostOf } from './brief.js';
import { rowSaved } from './row-news.js';

const GO = 'open the agent on them';
const NOT_NOW = 'not now';
const LINE_CHARS = 80;

export type SpecDeps = {
  readonly store: Store;
  readonly bus: EventBus;
  readonly asker: Pick<Asker, 'ask'>;
  readonly pool: Pick<Pool, 'acquire' | 'park'>;
  readonly repo: string;
  readonly adapters: readonly WorkerAdapter[];
  readonly open: (cli: AdapterId, again: { readonly from: string; readonly first: string }) => Promise<Result<string, string>>;
};

/** Another vendor's worker to write the tests: one that works with no terminal of yours, and not the room's own CLI. */
const testerOf = (adapters: readonly WorkerAdapter[], cli: AdapterId): WorkerAdapter | null => adapters.find((a) => a.capability.roomOnly !== true && a.capability.id !== cli) ?? null;

/** The spec task's line on its row, and to the client watching it. */
const sayOn = (d: Pick<SpecDeps, 'store' | 'bus'>, taskId: string, line: string): void => {
  d.store.updateTask(taskId, { lastAction: line });
  d.bus.emit({ type: 'task.alert', taskId, kind: 'room', detail: line });
};

/** The tester's one turn, run out: its words go nowhere but its row; what it wrote is what counts. */
const testerTurn = async (l: Leased, brief: string): Promise<string> => {
  let failed = '';
  for await (const e of l.worker.send(brief)) if (e.type === 'error') failed = e.message;
  return failed;
};

/** The tests written and committed on the spec task's branch: the files, and the commit they end at. */
const written = async (d: Pick<SpecDeps, 'store' | 'bus'>, taskId: string, l: Leased, o: { readonly prompt: string; readonly base: string; readonly runner: string }): Promise<Result<{ readonly files: readonly string[]; readonly tip: string }, string>> => {
  const failed = await testerTurn(l, testerBrief(o.prompt, [{ when: 'the work this prompt asks for is done', shall: o.prompt }], o.runner, { host: hostOf(l) }));
  const left = await commitLeft(l, { id: taskId, brief: `Tests first: ${lineOf(o.prompt, LINE_CHARS)}` }, d.store);
  if (!left.ok) return err(`the tests could not be committed: ${left.error}`);
  if (left.value !== '') sayOn(d, taskId, `committed the tests ${left.value}`);
  const head = await git(l.worktree.path, ['rev-parse', 'HEAD']);
  if (!head.ok) return head;
  const tip = head.value.trim();
  const changed = await changedIn(git, l.worktree.path, `${o.base}..${tip}`);
  if (!changed.ok) return changed;
  if (changed.value.length === 0) return err(`the tester wrote no tests${failed === '' ? '' : `: ${failed}`}`);
  return ok({ files: changed.value.map((c) => c.file), tip });
};

/** The rest of it, after the command has answered: the tests, the card, and on your word the room. */
const specThenRoom = async (d: SpecDeps, taskId: string, l: Leased, o: { readonly cli: AdapterId; readonly prompt: string; readonly base: string; readonly runner: string }): Promise<void> => {
  const tests = await written(d, taskId, l, o);
  await d.pool.park(l);
  if (!tests.ok) {
    if (!rowSaved(d.bus, taskId, d.store.updateTask(taskId, { state: 'failed', fromStates: ['running'], summary: tests.error }))) return;
    d.bus.emit({ type: 'task.failed', taskId, message: tests.error });
    return;
  }
  // Never "done": tests nobody has built against are no verified work (`grading.test.ts`). The row stays at work until
  // your card is answered, then steps aside for the room, or leaves its tests on its branch.
  sayOn(d, taskId, `the spec: ${tests.value.files.join(', ')} — your card opens the agent on them`);
  const answer = await d.asker.ask([`The spec for your ${o.cli} agent — tests another model wrote first, from your words alone:`, ...tests.value.files.map((f) => `  ${f}`), `for: ${lineOf(o.prompt, LINE_CHARS)}`].join('\n'), [GO, NOT_NOW], { taskId, outcomes: { [GO]: `your ${o.cli} opens on the tests, told to make them pass; /done holds it to them`, [NOT_NOW]: `the tests stay on #${taskId}'s branch — /diff ${taskId} reads them` } });
  const opened = answer === GO ? await d.open(o.cli, { from: tests.value.tip, first: `${o.prompt}\n\n${builderNote(tests.value.files)}` }) : err(`the tests stay on #${taskId}'s branch — /diff ${taskId} reads them`);
  if (opened.ok) d.store.updateTask(opened.value, { tested: `${o.base}..${tests.value.tip}` });
  const line = opened.ok ? `agent #${opened.value} opened on these tests` : opened.error;
  // Its part is over once the card is answered: the row steps off the board — its tests on its branch, `/diff` and
  // `/report` still know it. Written to the store alone, the open screen kept it "running · quiet 4m" (live, 2026-09-30).
  if (!rowSaved(d.bus, taskId, d.store.updateTask(taskId, { state: 'dropped', fromStates: ['running'], summary: line, dismissedAt: Date.now() }))) return;
  d.bus.emit({ type: 'task.dismissed', taskId });
  sayOn(d, taskId, line);
};

/** `/room spec <cli> <prompt>`: the tester set to work; its card comes when the tests are in. */
export const roomSpec = async (d: SpecDeps, cli: AdapterId, prompt: string): Promise<Result<string, string>> => {
  if (prompt.trim() === '') return err('usage: /drive spec <cli> <prompt> — another model writes the tests first, then your CLI makes them pass');
  const tester = testerOf(d.adapters, cli);
  if (tester === null) return err(`no other model here to write the tests — tests first needs a worker besides ${cli}`);
  const base = await repoHead(d.repo);
  if (!base.ok) return base;
  const runner = runnersIn((await declaredChecks(d.repo, base.value)).checks).join(' · ');
  if (runner === '') return err('your repo declares no checks — /checks ci has your agent declare them, then /drive spec');
  const brief = `tests first: ${lineOf(prompt, LINE_CHARS)}`;
  const filed = fileRoomTask(d, brief);
  if (!filed.ok) return filed;
  const taskId = filed.value;
  const id = identify({ store: d.store, repo: d.repo }, { taskId, line: brief, mode: 'implement' }, undefined);
  const got = await d.pool.acquire({ adapter: tester.capability.id, taskId, mode: 'implement', branch: id.branch, brief, fresh: true, from: base.value, commit: { brief: id.brief, ...(await leasedCredit(d, taskId)) } });
  if (!got.ok) {
    if (!rowSaved(d.bus, taskId, d.store.updateTask(taskId, { state: 'failed', fromStates: ['queued'], summary: got.error }))) return err('could not save tester state');
    return err(`the tester did not start: ${got.error}`);
  }
  const l = got.value;
  if (!rowSaved(d.bus, taskId, d.store.updateTask(taskId, { state: 'running', fromStates: ['queued'], workerId: l.worker.id, adapter: l.adapter, worktree: l.worktree.path, branch: l.worktree.branch, base: base.value }))) {
    await d.pool.park(l);
    return err('could not save tester state');
  }
  d.bus.emit({ type: 'task.started', taskId, workerId: l.worker.id, adapter: l.adapter, cwd: l.worktree.path, rulesHash: id.rulesHash, cardHash: id.cardHash, reason: 'writing the tests first', light: false });
  void specThenRoom(d, taskId, l, { cli, prompt: prompt.trim(), base: base.value, runner }).catch((e: unknown) => {
    const why = `the tests were not written: ${e instanceof Error ? e.message : String(e)}`;
    if (!rowSaved(d.bus, taskId, d.store.updateTask(taskId, { state: 'failed', fromStates: ['running'], summary: why }))) return;
    d.bus.emit({ type: 'task.failed', taskId, message: why });
  });
  return ok(`#${taskId}: ${tester.capability.id} writes the tests first — the spec comes to you as a card, then your ${cli} opens on them`);
};
