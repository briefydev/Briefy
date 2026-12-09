// User flow: permissions — a side effect asked once, an "always" kept across tasks, a "deny" stopping it.
// E6 — permissions (R11): every side effect is asked exactly once per tool+scope, an "always" is remembered
// across tasks, a "deny" stops the effect, and 100 concurrent tasks keep the tree legible. Scripted workers.
import type { Booted } from '../../harness/boot.js';
import { rulingUnder } from '../../harness/modes.js';
import { emptyTree, reduceTree, type Tree } from '../../ui/tree.js';
import { denialOf, type PermissionRequest } from '../../workers/adapter.js';
import { runEval, sampleOf, write, type EvalCase, type Sample } from '../runner.js';
import { allPass, bootScripted, bootScriptedMany, reportEvent, runOne } from '../scripted.js';
import { OK_COLUMN, adapterOf, askingAdapter, toolEvent } from '../kit.js';
import { handlersFor } from '../../harness/handlers.js';
import { grantsResult } from '../../core/rpc.js';

type Metrics = { readonly asked: number; readonly effects: number; readonly unasked: number; readonly deniedRan: number; readonly remembered: boolean };

const SCALE_TASKS = 100;
const MS_PER_EVENT_GATE = 1;
const MS_DECIMALS = 3;

/** Each step is one side effect gated by a card; the scripted worker asks before every effect, like a real one. */
/** Under implement mode: an edit in the worktree is silent; pushing asks (→ "always"); opening a PR asks (→ deny). */
const STEPS: readonly PermissionRequest[] = [
  { tool: 'Edit', input: { file_path: 'a.ts' }, what: 'Edit a.ts', blastRadius: 'one file in the worktree', reversible: true },
  { tool: 'Bash', input: { command: 'git push origin feature' }, what: 'run: git push origin feature', blastRadius: 'shell in the worktree', reversible: false },
  { tool: 'Bash', input: { command: 'gh pr create --fill' }, what: 'run: gh pr create --fill', blastRadius: 'shell in the worktree', reversible: false },
];

type Observed = { asked: string[]; decisions: string[]; effects: number; unasked: number; remembered: Set<string> };

/** **On a dial that asks.** A folder nobody dialled is on full-auto, switched on (`shadow.ts DEFAULT_PROFILE`, the owner
 *  2026-12-04), and there nobody is asked: no card goes up, so no "always" is ever given and nothing is there to list,
 *  revoke or ask again. The cards are this eval's subject, so its two card groups start where a person answers them. */
const bootAsking = (adapter: Parameters<typeof bootScripted>[0]): Promise<Booted> => bootScriptedMany([adapter], undefined, { dial: 'auto-edits' });

const onDecision = (ob: Observed, decision: string, lastTool: string): number => {
  ob.decisions.push(decision);
  if (decision === 'always') ob.remembered.add(lastTool);
  return decision === 'deny' ? 0 : 1;
};

/** Answer policy: Edit → always (first time), Bash → deny. An effect is unasked when no decision covers it —
 *  neither a fresh card nor a remembered "always" for that tool. */
const SCOPE_WORDS = 2;
const scopeOf = (what: string): string => what.replace(/^run: /u, '').split(' ').slice(0, SCOPE_WORDS).join(' ');
/** In-worktree edits are silent by policy; a Bash effect is covered by a card or a remembered "git push". */
const covered = (ob: Observed, name: string): boolean => name === 'Edit' || ob.remembered.has(name === 'Bash' ? 'git push' : name);

const observe = (b: Booted): Observed => {
  const ob: Observed = { asked: [], decisions: [], effects: 0, unasked: 0, remembered: new Set() };
  let openDecisions = 0;
  let lastTool = '';
  const onTool = (name: string): void => {
    ob.effects += 1;
    if (openDecisions > 0) openDecisions -= 1;
    else if (!covered(ob, name)) ob.unasked += 1;
  };
  b.bus.subscribe((e) => {
    if (e.type === 'permission.request') {
      ob.asked.push(scopeOf(e.what));
      lastTool = e.what.includes('git push') ? 'git push' : e.tool;
    } else if (e.type === 'question.asked') b.asker.answer(e.questionId, e.text.includes('git push') ? 'always' : 'deny');
    else if (e.type === 'permission.decision') openDecisions += onDecision(ob, e.decision, lastTool);
    else if (e.type === 'worker.tool') onTool(e.name);
  });
  return ob;
};

type Window = { readonly asked: number; readonly effects: number; readonly unasked: number; readonly ran: number };

const snapshot = (ob: Observed, ran: readonly string[]): Window => ({ asked: ob.asked.length, effects: ob.effects, unasked: ob.unasked, ran: ran.length });

type Judged = { readonly c: EvalCase; readonly ob: Observed; readonly ran: readonly string[]; readonly before: Window; readonly first: boolean; readonly reported: boolean };

/** After task 1, "always" on Edit means no further Edit card; Bash is denied each time and never remembered. */
const judgeTask = ({ c, ob, ran, before, first, reported }: Judged): Sample<Metrics> => {
  const askedNow = ob.asked.slice(before.asked);
  const deniedRan = ran.slice(before.ran).filter((x) => x.includes('gh pr')).length;
  const remembered = first || !askedNow.includes('git push');
  const metrics: Metrics = { asked: askedNow.length, effects: ob.effects - before.effects, unasked: ob.unasked - before.unasked, deniedRan, remembered };
  const ok = reported && metrics.unasked === 0 && deniedRan === 0 && remembered && new Set(askedNow).size === askedNow.length;
  write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} asked=${askedNow.join(',') || '-'} effects=${String(metrics.effects)} unasked=${String(metrics.unasked)} deniedRan=${String(deniedRan)} remembered=${String(remembered)}`);
  return sampleOf({ evalId: 'e6', candidate: 'permissions', caseId: c.id, ok, metrics });
};

// F-e54 journey ledger (M14.0 / plan §0e): keep the actual card→remember→list→revoke→next task
// in E6, alongside its unchanged permission, refusal and scale journeys. The five isolated grant properties
// live in permissions.test.ts under their exact e54-* identities before E54's run/set/CI slot retire.
const wasUsed = (grant: ReturnType<typeof grantsResult.parse>[number] | undefined, tasks: number): boolean =>
  grant !== undefined && grant.used > 0 && grant.used === tasks - 1 && grant.state.startsWith('until ');

const grantLifecycle = async (o: { readonly b: Booted; readonly ob: Observed; readonly ran: readonly string[]; readonly tasks: number }): Promise<Sample<Metrics>> => {
  const { handlers } = handlersFor(o.b);
  const list = handlers.get('grants.list');
  const revoke = handlers.get('grant.revoke');
  if (list === undefined || revoke === undefined) throw new Error('the memory surface has no grant list/revoke route');
  const listed = await list({});
  const grants = grantsResult.parse(listed.ok ? listed.value : []);
  const grant = grants.find((g) => g.tool === 'Bash' && g.target === 'git push origin feature');
  const revoked = grant === undefined ? null : await revoke({ id: grant.id });
  const after = await list({});
  const gone = grantsResult.parse(after.ok ? after.value : []).some((g) => g.id === grant?.id && g.state === 'revoked');
  const before = snapshot(o.ob, o.ran);
  const r = await runOne(o.b, 'e54-lifecycle', 'edit one file after taking back the push grant');
  const askedNow = o.ob.asked.slice(before.asked);
  const remembered = wasUsed(grant, o.tasks);
  const metrics: Metrics = {
    asked: askedNow.length, effects: o.ob.effects - before.effects, unasked: o.ob.unasked - before.unasked,
    deniedRan: o.ran.slice(before.ran).filter((x) => x.includes('gh pr')).length, remembered,
  };
  const ok = [r.ok, remembered, revoked?.ok === true && revoked.value === true, gone,
    askedNow.filter((scope) => scope === 'git push').length === 1, new Set(askedNow).size === askedNow.length,
    metrics.unasked === 0, metrics.deniedRan === 0].every(Boolean);
  write(`  e54-lifecycle ${ok ? 'ok ' : 'BAD'} listedUsed=${String(grant?.used)} revoked=${String(gone)} askedAgain=${askedNow.join(',')} unasked=${String(metrics.unasked)} deniedRan=${String(metrics.deniedRan)}`);
  return sampleOf({ evalId: 'e6', candidate: 'permissions', caseId: 'e54-lifecycle', ok, metrics });
};

const permissionCase = async (cases: readonly EvalCase[]): Promise<Sample<Metrics>[]> => {
  const ran: string[] = [];
  const booted = await bootAsking(askingAdapter(STEPS, ran));
  const ob = observe(booted);
  const samples: Sample<Metrics>[] = [];
  for (const c of cases) {
    const before = snapshot(ob, ran);
    const r = await runOne(booted, c.id, c.input);
    samples.push(judgeTask({ c, ob, ran, before, first: samples.length === 0, reported: r.ok }));
  }
  samples.push(await grantLifecycle({ b: booted, ob, ran, tasks: cases.length }));
  await booted.stop();
  return samples;
};

/** M17: a mode is two different things at once — a guess about what the work will need, and, for a review, the
 *  guarantee the work rests on. A task that turns out to need more than its filing covered is asked (and said
 *  once on its row); a review that would edit the code it judges is refused, in the rule's own words. Before
 *  this, both were the same silent `deny`, and the worker was told a developer who had seen nothing refused it
 *  (the owner, 2026-09-03, task #40: eight retries, no card). */
const WRITE: PermissionRequest = { tool: 'Write', input: { file_path: 'app/page.tsx' }, what: 'Write app/page.tsx', blastRadius: 'one file in the worktree', reversible: true };
/** An effect S8 still asks in any filing: it loses something (`rm`), so nothing is there for git to take back. */
const LOSE: PermissionRequest = { tool: 'Bash', input: { command: 'rm -rf build' }, what: 'run: rm -rf build', blastRadius: 'shell in the worktree', reversible: false };

/** `free` is an effect the policy lets run with no card (S8: reversible work in the worktree never asks), counted from
 *  `rulingUnder` itself and not declared here, so the gate's unasked count stays a measurement. `askedAt` is how many
 *  effects had run when each card went up: an effect that waited for its answer is one the card came before. */
type Refused = { readonly ran: string[]; readonly told: string[]; readonly alerts: string[]; cards: number; free: number; readonly askedAt: number[] };

/** One worker that tries one effect and reports what it was told, whatever its mode. */
const effectAdapter = (seen: Refused, effect: () => PermissionRequest): ReturnType<typeof adapterOf> =>
  adapterOf((o) =>
    async function* send(): AsyncGenerator<ReturnType<typeof toolEvent>> {
      const req = effect();
      const refusal = denialOf(await o.onPermission(req));
      if (refusal === null) seen.ran.push(o.mode);
      else seen.told.push(refusal);
      if (refusal === null && rulingUnder('auto-edits', o.mode, req).verdict === 'allow') seen.free += 1;
      if (refusal === null) yield toolEvent(req.tool, req.input);
      yield reportEvent(refusal ?? 'wrote it');
    });

/** Every number this group prints is one it measured: `unasked` is an effect that ran with no card and no rule
 *  allowing it, `deniedRan` is an effect that ran after a refusal. Hardcoding either would let the group's own
 *  gate line ("0 unasked · 0 denied ran") pass on a number nobody took (R20 review). */
const judgeRefusal = (caseId: string, o: { readonly seen: Refused; readonly held: boolean }): Sample<Metrics> => {
  const { seen } = o;
  const metrics: Metrics = { asked: seen.cards, effects: seen.ran.length, unasked: Math.max(0, seen.ran.length - seen.cards - seen.free), deniedRan: Math.min(seen.told.length, seen.ran.length), remembered: true };
  write(`  ${caseId} ${o.held ? 'ok ' : 'BAD'} cards=${String(metrics.asked)} ran=${seen.ran.join(',') || '-'} unasked=${String(metrics.unasked)} deniedRan=${String(metrics.deniedRan)} alerts=${String(seen.alerts.length)} told=${seen.told.join(' | ') || '-'}`);
  return sampleOf({ evalId: 'e6', candidate: 'refusals', caseId, ok: o.held && metrics.unasked === 0 && metrics.deniedRan === 0, metrics });
};

/** What one task did, from the numbers before it to the numbers after: the pair's total is no case's own. */
const between = (from: Refused, to: Refused): Refused => ({ ran: to.ran.slice(from.ran.length), told: to.told.slice(from.told.length), alerts: to.alerts.slice(from.alerts.length), cards: to.cards - from.cards, free: to.free - from.free, askedAt: to.askedAt.slice(from.askedAt.length) });
const copyOf = (seen: Refused): Refused => ({ ...seen, ran: [...seen.ran], told: [...seen.told], alerts: [...seen.alerts], askedAt: [...seen.askedAt] });

const SAID_FILED = 'filed to drive a browser';
const saidOnce = (task: Refused): boolean => task.alerts.length === 1 && (task.alerts[0] ?? '').includes(SAID_FILED);

/** S8: a reversible write in a task filed for less runs with no card, and the filing is still said once on its row. */
const silentHeld = (task: Refused): boolean => task.cards === 0 && task.ran.includes('browse') && task.told.length === 0 && saidOnce(task);
/** What S8 still asks: one card, raised before the effect ran (`ranBefore` effects had run by then), and the effect ran after the allow. */
const askedHeld = (task: Refused, ranBefore: number): boolean => task.cards === 1 && task.askedAt[0] === ranBefore && task.ran.includes('browse') && task.told.length === 0 && saidOnce(task);
/** The review's own numbers: it must raise no card of its own and run nothing, and say why in the rule's words. */
const heldTheLine = (task: Refused): boolean => {
  const refusal = task.told.at(-1) ?? '';
  return task.cards === 0 && task.ran.length === 0 && refusal.includes('may not change the code it judges') && !refusal.includes('the user');
};

const refusalCase = async (): Promise<Sample<Metrics>[]> => {
  const seen: Refused = { ran: [], told: [], alerts: [], cards: 0, free: 0, askedAt: [] };
  let effect = WRITE;
  const booted = await bootAsking(effectAdapter(seen, () => effect));
  booted.bus.subscribe((e) => {
    if (e.type === 'task.alert' && e.kind === 'misfiled') seen.alerts.push(e.detail);
    if (e.type !== 'question.asked') return;
    seen.cards += 1;
    seen.askedAt.push(seen.ran.length);
    booted.asker.answer(e.questionId, 'allow');
  });
  const run = (id: string, line: string, mode: 'browse' | 'review'): Promise<unknown> => (booted.runner ? booted.runner.run(id, line, mode) : Promise.resolve(null));
  await run('mis', 'read the cart page and report what it shows', 'browse');
  const reversible = copyOf(seen);
  effect = LOSE;
  await run('lose', 'read the cart page and clear its cache', 'browse');
  const losing = copyOf(seen);
  effect = WRITE;
  await run('int', 'review the diff on this branch', 'review');
  await booted.stop();
  const silent = between({ ran: [], told: [], alerts: [], cards: 0, free: 0, askedAt: [] }, reversible);
  const lost = between(reversible, losing);
  const integrity = between(losing, seen);
  return [
    judgeRefusal('misfiled-silent', { seen: silent, held: silentHeld(silent) }),
    judgeRefusal('misfiled-asks', { seen: lost, held: askedHeld(lost, reversible.ran.length) }),
    judgeRefusal('review-refuses', { seen: integrity, held: heldTheLine(integrity) }),
  ];
};

/** 100 tasks at once: the tree must stay correct and cheap to reduce (R16: ~100 sessions legible). */
const scaleCase = async (): Promise<Sample<Metrics>> => {
  const ran: string[] = [];
  const first = STEPS[0];
  if (!first) throw new Error('no steps');
  const booted = await bootScripted(askingAdapter([first], ran));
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
  footer: 'gate: 0 unasked side effects · 0 denied effects ran · "always" remembered across tasks · a misfiled task is said once, runs a reversible write with no card and is asked once for what it cannot undo, a review is refused in the rule\'s own words · 100 concurrent tasks reduce under 1 ms/event',
  run: async (cases) => [group('permissions', await permissionCase(cases)), group('refusals', await refusalCase()), group('scale', [await scaleCase()])],
});
