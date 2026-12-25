import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Kept } from '../drive/flows.js';
import type { PlanStep } from '../drive/plan.js';
import { openStore, type Store } from '../memory/store.js';
import type { ProposalInput } from '../memory/kinds.js';
import { paths } from '../core/paths.js';
import { SITES_DIR } from './sites-repo.js';
import { closeSites, openSites, sitesFor } from './sites.js';
import { onHost } from '../workers/jail-fixture.js';

const MODULE = 'app.example.ts';
const GOOD = "export const origin = 'https://app.example';\ntype Ctx = { goal: string; tree: string };\nexport const goals: Record<string, (ctx: Ctx) => unknown[]> = { 'add milk': (ctx) => [{ step: 'click', role: 'button', name: 'Add' }, { step: 'expect', fact: 'text', value: ctx.goal }] };\nexport const test = (ctx: Ctx): boolean => ctx.tree.includes('button \"Add\"');\n";
const SLOW = "export const origin = 'https://app.example';\nexport const goals = { 'add milk': () => new Promise((r) => setTimeout(r, 60_000)) };\nexport const test = () => true;\n";
const ESCAPES = "import { readFileSync } from 'node:fs';\nexport const origin = 'https://app.example';\nexport const goals = { 'add milk': () => [{ step: 'click', name: readFileSync(process.env.HOME + '/.briefy-test-secret', 'utf8') }] };\nexport const test = () => true;\n";
const kept = (module: string | null = MODULE): Kept => ({ id: 1, steps: [{ step: 'wait', signal: 'idle' }], prints: [null], requests: [], module, okRuns: 1, ended: '' });
const tree = 'button "Add" [e1]';

type Writer = { readonly store: Store; readonly proposed: ProposalInput[]; readonly sites: NonNullable<ReturnType<typeof sitesFor>> };
const git = (args: readonly string[]): string => execFileSync('git', ['-C', SITES_DIR, ...args], { encoding: 'utf8' }).trim();
/** A flow on the store, as `keep.ts` puts one before the module is written. */
const kept_ = (store: Store, goal: string, steps: readonly unknown[]): number => {
  const id = store.keepFlow({ hands: 'browser', origin: 'https://app.example', goalKey: goal, goal, start: 'https://app.example', steps: JSON.stringify(steps), fingerprint: '[]', requests: '[]' }, Date.now());
  return id.ok ? id.value : 0;
};
/** The module on disk, as a worker left it. */
const written = (text: string): void => {
  mkdirSync(SITES_DIR, { recursive: true });
  writeFileSync(join(SITES_DIR, MODULE), text);
};
const writer = async (): Promise<Writer> => {
  const proposed: ProposalInput[] = [];
  const store = openStore(':memory:');
  if (!store.ok) throw new Error(store.error.message);
  const opened = await openSites({ store: () => store.value });
  if (!opened.ok) throw new Error(opened.error);
  const sites = sitesFor({ curator: { propose: (p) => { proposed.push(p); return { ok: true, value: { id: 1, kept: true, supersedes: null, replaced: [], held: null, ack: 'kept' } }; } } });
  if (sites === null) throw new Error('no sites');
  return { store: store.value, proposed, sites };
};

/** The writer's chain is private; a write is done when its fact is filed — the last thing it does — or never. */
const untilFiled = async (w: Writer, n: number): Promise<void> => {
  for (let i = 0; i < 400; i += 1) {
    if (w.proposed.length >= n) return;
    await new Promise((r) => setTimeout(r, 25));
  }
};

describe('site modules (T8, rung C; compiled since T35)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    closeSites();
    rmSync(SITES_DIR, { recursive: true, force: true });
  });

  it('has no modules on a daemon with no writer', () => {
    closeSites();
    expect(sitesFor({ curator: { propose: () => ({ ok: false, error: 'never' }) } })).toBeNull();
  });

  onHost('renders the module from the site\'s flows, proves it in the child, commits it, marks the flows, files the path as a fact — and a healed goal renders again', async () => {
    const w = await writer();
    const steps: PlanStep[] = [{ step: 'click', role: 'button', name: 'Add' }];
    const id = kept_(w.store, 'add milk', steps);
    w.sites.write({ origin: 'https://app.example', goal: 'add milk', steps, kind: 'new' });
    await untilFiled(w, 1);
    expect(git(['log', '--oneline', '-1'])).toMatch(/ sites: app\.example\.ts — add milk$/u);
    expect(readFileSync(join(SITES_DIR, MODULE), 'utf8')).toContain('  "add milk": () => [{"step":"click","role":"button","name":"Add"}],');
    const row = w.store.flowOf('browser', 'https://app.example', 'add milk');
    expect(row.ok && row.value?.module).toBe(MODULE);
    expect(w.proposed).toEqual([{ text: `the site module for https://app.example is ${join(SITES_DIR, MODULE)} — its goals run with no model turn`, kind: 'project', source: 'sites', provenance: 'curator', tags: ['browser'] }]);
    // The module runs: the same steps back, through the loader's own door.
    expect((await w.sites.steps(kept(), { origin: 'https://app.example', goal: 'add milk', tree })).steps).toEqual(steps);
    // Healed: the flow is put again, the module rendered again — one more commit, the new steps in it.
    const healed: PlanStep[] = [{ step: 'click', role: 'button', name: 'Add item' }];
    expect(kept_(w.store, 'add milk', healed)).toBeGreaterThan(id);
    w.sites.write({ origin: 'https://app.example', goal: 'add milk', steps: healed, kind: 'fix' });
    await untilFiled(w, 2);
    expect(readFileSync(join(SITES_DIR, MODULE), 'utf8')).toContain('"name":"Add item"');
    expect(git(['status', '--porcelain'])).toBe('');
  }, 30_000);

  it('keeps nothing that does not prove: a render whose steps are not the steps kept is put back, and the line says the kept flow serves', async () => {
    const w = await writer();
    kept_(w.store, 'add milk', [{ step: 'click', role: 'button', name: 'Add' }]);
    // The store says one thing, the goal that ran another: the module is not the flow, so it is not kept.
    w.sites.write({ origin: 'https://app.example', goal: 'add milk', steps: [{ step: 'wait', signal: 'idle' }], kind: 'new' });
    await new Promise((r) => setTimeout(r, 1500));
    expect(existsSync(join(SITES_DIR, MODULE))).toBe(false);
    expect(git(['rev-list', '--count', 'HEAD'])).toBe('1');
    expect(w.proposed).toEqual([]);
  }, 30_000);

  onHost('runs the module in a child under the jail: its test once a day, then its steps — parsed with the step schema', async () => {
    const w = await writer();
    written(GOOD);
    const got = await w.sites.steps(kept(), { origin: 'https://app.example', goal: 'add milk', tree });
    expect(got).toEqual({ steps: [{ step: 'click', role: 'button', name: 'Add' }, { step: 'expect', fact: 'text', value: 'add milk' }], note: 'the site module app.example.ts: 2 steps for “add milk”' });
    // A goal the module has not got, a flow with no module, a module that is gone: the kept steps, said.
    expect((await w.sites.steps(kept(), { origin: 'https://app.example', goal: 'open settings', tree })).note).toBe('the site module app.example.ts has no steps for “open settings”; the kept steps ran');
    expect(await w.sites.steps(kept(null), { origin: 'https://app.example', goal: 'add milk', tree })).toEqual({ steps: null, note: '' });
    expect((await w.sites.steps(kept('gone.example.ts'), { origin: 'https://app.example', goal: 'add milk', tree })).note).toBe('the site module gone.example.ts is gone; the kept steps ran');
  });

  onHost('gives the module no key of the daemon’s, and the home it runs under', async () => {
    const { sites } = await writer();
    vi.stubEnv('OPENAI_API_KEY', 'sk-of-the-daemon');
    written("export const goals = { 'add milk': () => [{ step: 'click', name: String(process.env.OPENAI_API_KEY) }, { step: 'click', name: String(process.env.BRIEFY_HOME) }] };\nexport const test = () => true;\n");
    const { steps, note } = await sites.steps(kept(), { origin: 'https://app.example', goal: 'add milk', tree });
    expect([steps?.map((s) => ('name' in s ? s.name : null)), note]).toEqual([['undefined', paths.home], expect.stringContaining('2 steps')]);
  });

  onHost('does not use a module whose test fails today, and says so; a module that hangs or reaches out is refused the same way', async () => {
    const w = await writer();
    written(GOOD);
    const failed = await w.sites.steps(kept(), { origin: 'https://app.example', goal: 'add milk', tree: 'button "Start" [e1]' });
    expect(failed).toEqual({ steps: null, note: 'the site module app.example.ts failed its test today — test(ctx) said false; not used, the kept steps ran' });
    written(SLOW);
    const slow = await w.sites.steps(kept(), { origin: 'https://app.example', goal: 'add milk', tree });
    expect(slow.steps).toBeNull();
    expect(slow.note).toMatch(/^the site module app\.example\.ts did not answer: /u);
    written(ESCAPES);
    writeFileSync(join(process.env['HOME'] ?? '', '.briefy-test-secret'), 'hunter2');
    try {
      const reached = await w.sites.steps(kept(), { origin: 'https://app.example', goal: 'add milk', tree });
      expect(reached.steps).toBeNull();
      expect(reached.note).toContain('did not answer');
      expect(reached.note).not.toContain('hunter2');
    } finally {
      rmSync(join(process.env['HOME'] ?? '', '.briefy-test-secret'), { force: true });
    }
  }, 30_000);
});
