// E27 — the review loop (A3, §11l step 4): work you asked for is reviewed by a session on the model chosen for the
// reviewer — here the second vendor, chosen as a developer would with `/role reviewer` (16.5: a review stays in the
// family that wrote the work unless you say otherwise) — reading
// the branch it reviews; a blocker becomes exactly one fix task on that same branch, and the loop stops there.
// Two scripted adapters, a seeded defect, deterministic judges.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SpawnOptions } from '../../workers/adapter.js';
import type { Capability, WorkerAdapter } from '../../workers/adapter.js';
import type { TaskRow } from '../../memory/store.js';
import { commitAll, fixtureRepo } from '../../workers/fixture.js';
import { OK_COLUMN, allPass, askedOf, bootScriptedMany, capabilityNamed, oneActAdapter, ratio, readIn, reportWith, runEval, runOne, sampleOf, type Sample, type WorkerEvent, untilQuiet, write } from '../kit.js';

type Metrics = {
  readonly reviews: number;
  readonly onAnotherModel: boolean;
  readonly sawTheCode: boolean;
  readonly blockers: number;
  readonly fixes: number;
  readonly fixOnTheBranch: boolean;
  readonly stopped: boolean;
  readonly offFilesNothing: boolean;
  /** A review that lands on the model that wrote the code says so; a genuinely independent one says nothing. */
  readonly saysWhenNotIndependent: boolean;
};

const FILE = 'divide.js';
const DEFECT = 'export const divide = (a, b) => a / b;\n';
const FIXED = 'export const divide = (a, b) => (b === 0 ? null : a / b);\n';
const CHECKS = 9;
const DEFECT_LINE = 1;
const SUMMARY_CHARS = 60;

const IMPLEMENTER: Capability = capabilityNamed('codex', 'plan');
const REVIEWER: Capability = capabilityNamed('raw-openai', 'api');

const seen = { reviewSawCode: false, fixSawCode: false };

/** One script, three roles — decided by what the brief asks for, as a real worker would read it. */
const act = (o: SpawnOptions, brief: string): WorkerEvent => {
  const asked = askedOf(brief);
  if (asked.startsWith('Review the change')) {
    // The whole point of `from`: the reviewer is standing in the branch it reviews.
    seen.reviewSawCode = readIn(o.cwd, FILE) === DEFECT;
    return reportWith('divide by zero is not handled', [], 'modified');
  }
  if (asked.startsWith('Fix what the review')) {
    seen.fixSawCode = readIn(o.cwd, FILE) === DEFECT;
    writeFileSync(join(o.cwd, FILE), FIXED);
    commitAll(o.cwd, 'guard against a zero divisor');
    return reportWith('guarded the zero divisor', [FILE]);
  }
  writeFileSync(join(o.cwd, FILE), DEFECT);
  commitAll(o.cwd, 'add divide');
  return reportWith('added divide', [FILE]);
};

/** The reviewer reports findings, so its report carries them; every other role reports changes. */
const withFindings = (event: WorkerEvent): WorkerEvent =>
  event.type === 'output' && event.output.kind === 'report' && event.output.summary.includes('divide by zero')
    ? { type: 'output', output: { ...event.output, findings: [{ path: FILE, line: DEFECT_LINE, severity: 'blocker', claim: 'divide(a, 0) returns Infinity; guard the zero divisor' }] } }
    : event;

const worker = (capability: Capability): WorkerAdapter => oneActAdapter((o, input) => withFindings(act(o, input)), capability);

type Run = { readonly rows: readonly TaskRow[]; readonly reviewed: readonly { readonly blockers: number; readonly adapter: string }[]; readonly notIndependent: number };

const play = async (mode: 'on' | 'off'): Promise<Run> => {
  const repo = await fixtureRepo({ 'package.json': '{ "name": "e27" }\n' }, 'base');
  const b = await bootScriptedMany([worker(IMPLEMENTER), worker(REVIEWER)], repo);
  await b.tasks.setReviewMode(mode);
  b.tasks.pin('e27-01', 'codex');
  await b.front.chooseRole('reviewer', 'raw-openai');
  const reviewed: { blockers: number; adapter: string }[] = [];
  let notIndependent = 0;
  b.bus.subscribe((e) => {
    if (e.type === 'task.reviewed') reviewed.push({ blockers: e.blockers, adapter: e.adapter });
    if (e.type === 'task.alert' && e.detail.includes('not independent')) notIndependent += 1;
  });
  const quiet = untilQuiet(b.bus, SETTLE_MS, () => reviewed.length > 0);
  await runOne(b, 'e27-01', 'add a divide helper');
  if (mode === 'on') await Promise.race([quiet, new Promise<void>((r) => setTimeout(r, WAIT_MS))]);
  const rows = b.store.tasks();
  await b.stop();
  return { rows: rows.ok ? rows.value : [], reviewed, notIndependent };
};

const SETTLE_MS = 300;
const WAIT_MS = 15_000;

await runEval<Metrics>({
  id: 'e27',
  casesPath: 'src/evals/sets/e27.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'loop', label: 'review · other model · right tree · one fix · stops', align: 'right' },
  ],
  footer: 'gate: a finished task is reviewed on another model, in the branch it reviews; one blocker is one fix task on that branch; the loop stops there; /review off files nothing',
  run: async () => {
    const on = await play('on');
    const off = await play('off');
    const reviews = on.rows.filter((r) => r.mode === 'review');
    const fixes = on.rows.filter((r) => r.reviewOf !== null && r.mode === 'implement');
    const first = reviews[0];
    const m: Metrics = {
      reviews: reviews.length,
      onAnotherModel: first?.adapter === 'raw-openai',
      sawTheCode: seen.reviewSawCode,
      blockers: on.reviewed[0]?.blockers ?? 0,
      fixes: fixes.length,
      fixOnTheBranch: seen.fixSawCode && fixes[0]?.state === 'done',
      stopped: reviews.length === 1 && fixes.length === 1,
      offFilesNothing: off.rows.filter((r) => r.mode === 'review').length === 0,
      saysWhenNotIndependent: on.notIndependent === 0,
    };
    const passed = [m.reviews === 1, m.onAnotherModel, m.sawTheCode, m.blockers === 1, m.fixes === 1, m.fixOnTheBranch, m.stopped, m.offFilesNothing, m.saysWhenNotIndependent];
    const ok = passed.every(Boolean);
    write(`  review loop ${ok ? 'ok ' : 'BAD'} reviews=${String(m.reviews)} adapter=${first?.adapter ?? '-'} sawCode=${String(m.sawTheCode)} blockers=${String(m.blockers)} fixes=${String(m.fixes)} fixSawCode=${String(seen.fixSawCode)} offFilesNothing=${String(m.offFilesNothing)}`);
    write(`  rows: ${on.rows.map((r) => `#${r.id} ${r.mode}${r.reviewOf === null ? '' : `(of #${r.reviewOf})`} ${r.state} ${r.adapter ?? '-'} ${r.summary.slice(0, SUMMARY_CHARS)}`).join(' · ')}`);
    const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e27', candidate: 'review', caseId: 'e27-01', ok, metrics: m })];
    return [allPass('review', samples, { loop: ratio(passed.filter(Boolean).length, CHECKS) })];
  },
});
