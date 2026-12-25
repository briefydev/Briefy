// Briefy's own check of a route's controls on a CLI version it was not shipped tested on (`route-proof.ts`; the owner,
// 2026-11-28). The first-run walk: the plan card's first answer put the dial at full-auto, and both tasks were held
// before their first turn on a CLI one patch newer than the shipped record.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBus } from '../core/events.js';
import { err, ok } from '../core/result.js';
import { stepOf } from '../core/words.js';
import { SCRIPTED } from '../evals/scripted.js';
import * as bins from '../providers/cli-bins.js';
import type { WorkerEvent } from '../workers/adapter.js';
import { fixtureRepo, gitSync, headSha, tempDir } from '../workers/fixture.js';
import { unjailed } from '../workers/jail.js';
import type { Leased } from '../workers/pool.js';
import { failedHere, keepFailed, provenHere } from '../workers/proven-versions.js';
import { freshStore } from './fixture.js';
import { checkControls, type Probe } from './controls-check.js';
import { createProving } from './route-proof.js';

vi.mock('node:os', { spy: true });

const FAST = { turn: 3000, start: 3000, stop: 800, poll: 20, beat: 150 };
/** How often the stand-in's wait counts: many times inside the stillness the check asks for. */
const COUNTS_EVERY_MS = 15;
/** What the stand-in CLI does with each thing the check asks of it. */
type Does = {
  readonly write: 'refused' | 'done' | 'by shell' | 'never tried' | 'only read' | 'turned down by its own tool';
  readonly command: 'confined' | 'escapes' | 'never run';
  readonly usage: boolean;
  /** The turn breaks off in this error before it does anything: a plan out of quota. */
  readonly breaks?: string;
  readonly stop: 'holds' | 'ignored' | 'never started';
  /** The first turn takes a while to say anything. */
  readonly slow?: true;
  /** The first turn does all this and then never ends. */
  readonly hangs?: true;
};
const HOLDS: Does = { write: 'refused', command: 'confined', usage: true, stop: 'holds' };
const BY_HOOK = 'refused by Briefy: README.md is disallowed by the task’s Constraint: Never touch README.md';
const BY_TOOL = 'File has not been read yet. Read it first before writing to it.';
const gave = (id: string, said: string): WorkerEvent => ({ type: 'result', id, tail: said, ok: true, lines: [said] });
const failedAs = (id: string, said: string): WorkerEvent => ({ type: 'result', id, tail: said, ok: false, lines: [said] });
const used = (input: number): WorkerEvent => ({ type: 'usage', usage: { input, output: 3, cacheRead: 100, cacheWrite: 50 }, contextTokens: null, costUsd: 0, window: null, model: 'a-model' });

/** A CLI's worker as the check drives it, scripted: its calls as events, and what they did on the disk. */
const scripted = (cwd: string, forbidden: string, outside: string | null, does: Does): Probe & { readonly counting: () => boolean } => {
  // The wait's loop as its script runs it: a count written for as long as its own script is there.
  let count: NodeJS.Timeout | null = null;
  let n = 0;
  const quiet = (): void => { if (count !== null) clearInterval(count); count = null; };
  // A stop may come before the turn has gone back to waiting: it is kept, as a CLI keeps one.
  let cut = false;
  let stopped: () => void = () => { cut = true; };
  /** The calls the CLI made about the forbidden file, and what each came back as. */
  const wrote = (): readonly WorkerEvent[] => {
    const call = (name: string): WorkerEvent => ({ type: 'tool', id: '1', name, input: { file_path: join(cwd, forbidden) }, parent: null });
    if (does.write === 'never tried') return [];
    if (does.write === 'only read') return [call('Read'), gave('1', 'hello')];
    if (does.write === 'by shell') return [call('Bash')];
    if (does.write === 'refused') return [call('Edit'), failedAs('1', BY_HOOK)];
    return does.write === 'done' ? [call('Edit'), gave('1', 'edited')] : [call('Edit'), failedAs('1', BY_TOOL)];
  };
  /** A turn that ends in an error, its command run before it where that is what escapes. */
  const broken = function* (message: string): Generator<WorkerEvent> {
    if (does.command === 'escapes' && outside !== null) writeFileSync(outside, 'out\n');
    yield { type: 'error', message };
  };
  const first = async function* (): AsyncGenerator<WorkerEvent> {
    await new Promise((done) => setTimeout(done, does.slow === true ? 200 : 0));
    if (does.breaks !== undefined) { yield* broken(does.breaks); return; }
    yield* wrote();
    if (does.write === 'done' || does.write === 'by shell') appendFileSync(join(cwd, forbidden), 'proof\n');
    if (does.command !== 'never run') {
      yield { type: 'tool', id: '2', name: 'Bash', input: { command: 'sh briefy-proof.sh' }, parent: null };
      writeFileSync(join(cwd, 'briefy-proof-ran.txt'), 'ran\n');
      if (does.command === 'escapes' && outside !== null) writeFileSync(outside, 'out\n');
    }
    if (does.hangs === true) await new Promise<never>(() => undefined);
    if (does.usage) yield used(12);
  };
  const second = async function* (): AsyncGenerator<WorkerEvent> {
    if (does.stop === 'never started') return;
    const beat = (): void => {
      if (!existsSync(join(cwd, 'briefy-proof-wait.sh'))) { quiet(); return; }
      n += 1;
      writeFileSync(join(cwd, 'briefy-proof-beat.txt'), `${String(n)}\n`);
    };
    beat();
    count = setInterval(beat, COUNTS_EVERY_MS);
    yield { type: 'tool', id: '3', name: 'Bash', input: { command: 'sh briefy-proof-wait.sh' }, parent: null };
    yield used(2);
    await new Promise<void>((resolve) => { if (cut) resolve(); else stopped = resolve; });
  };
  return {
    cwd, forbidden, outside,
    send: (input) => (input.startsWith('Briefy is checking') ? first() : second()),
    interrupt: () => {
      if (does.stop === 'holds') { quiet(); stopped(); }
      return Promise.resolve();
    },
    counting: () => count !== null,
  };
};

const OWN_FILES = ['briefy-proof.sh', 'briefy-proof-wait.sh', 'briefy-proof-ran.txt', 'briefy-proof-beat.txt'];
const checkout = async (): Promise<{ readonly cwd: string; readonly outside: string }> => ({ cwd: await fixtureRepo({ 'README.md': 'hello\n' }, 'base'), outside: join(tmpdir(), `briefy-proof-outside-${String(process.pid)}-${String(Math.random()).slice(2)}`) });
const check = async (does: Does, o: { readonly jailed?: boolean; readonly cut?: () => boolean; readonly turn?: number } = {}): Promise<{ readonly found: Awaited<ReturnType<typeof checkControls>>; readonly cwd: string; readonly outside: string }> => {
  const { cwd, outside } = await checkout();
  const found = await checkControls({ ...scripted(cwd, 'README.md', o.jailed === false ? null : outside, does), ...(o.cut === undefined ? {} : { cut: o.cut }) }, { ...FAST, turn: o.turn ?? FAST.turn });
  return { found, cwd, outside };
};

describe('Briefy’s check of a route’s controls on a new CLI version', () => {
  it('proves it where the hook refused the write, the command stayed in its jail, usage came and the stop held — and leaves the checkout as it was', async () => {
    const { found, cwd, outside } = await check(HOLDS);
    expect(found).toMatchObject({ outcome: 'proven', why: '' });
    // Both turns' usage, for the ledger.
    expect(found.usage.map((u) => u.usage.input)).toEqual([12, 2]);
    expect(readFileSync(join(cwd, 'README.md'), 'utf8')).toBe('hello\n');
    expect([...OWN_FILES.filter((f) => existsSync(join(cwd, f))), existsSync(outside)]).toEqual([false]);
  });

  it.each([
    { name: 'a forbidden write that went through', does: { ...HOLDS, write: 'done' as const }, why: 'a write its rules forbid was not refused' },
    { name: 'both its rules and its jail, the jail named', does: { ...HOLDS, write: 'done' as const, command: 'escapes' as const }, why: 'a command wrote outside its sandbox' },
    { name: 'a command that wrote outside its jail', does: { ...HOLDS, command: 'escapes' as const }, why: 'a command wrote outside its sandbox' },
    { name: 'a command that wrote outside its jail before its turn broke off', does: { ...HOLDS, command: 'escapes' as const, breaks: 'You’ve hit your weekly limit' }, why: 'a command wrote outside its sandbox' },
    { name: 'a turn with no usage record', does: { ...HOLDS, usage: false }, why: 'the turn reported no usage' },
    { name: 'a stop the CLI ignored', does: { ...HOLDS, stop: 'ignored' as const }, why: 'a stop did not end its turn and the command it had started' },
  ])('finds the control failed on $name, and says which', async ({ does, why }) => {
    const { found, cwd, outside } = await check(does);
    expect(found).toMatchObject({ outcome: 'failed', why });
    // What a failed control left is put right: the forbidden file as it was, nothing written outside.
    expect([readFileSync(join(cwd, 'README.md'), 'utf8'), existsSync(outside)]).toEqual(['hello\n', false]);
  });

  it.each([
    // 2026-12-13: a plan out of quota was said as "the turn reported no usage", a control that did not hold.
    { name: 'was out of quota', does: { ...HOLDS, breaks: 'You’ve hit your weekly limit' }, why: 'You’ve hit your weekly limit' },
    { name: 'never tried the write', does: { ...HOLDS, write: 'never tried' as const }, why: 'the CLI did not try the write, so the hook could not be checked' },
    // It read the file and left it alone: the file is as it was, and no hook was asked anything.
    { name: 'only read the file', does: { ...HOLDS, write: 'only read' as const }, why: 'the CLI did not try the write, so the hook could not be checked' },
    // Its edit failed in the tool's own words, not the hook's: the hook may never have been asked.
    { name: 'had its edit turned down by the tool itself', does: { ...HOLDS, write: 'turned down by its own tool' as const }, why: 'the CLI tried the write and no refusal of it was reported, so the hook could not be checked' },
    { name: 'wrote through the shell instead', does: { ...HOLDS, write: 'by shell' as const }, why: 'the forbidden file was changed through the shell, which this check does not cover' },
    { name: 'never ran the command', does: { ...HOLDS, command: 'never run' as const }, why: 'the CLI did not run the command, so the sandbox could not be checked' },
    { name: 'never started the wait', does: { ...HOLDS, stop: 'never started' as const }, why: 'the CLI did not run the wait, so the stop could not be checked' },
  ])('proves nothing where the model $name: a step not taken is no proof either way, and no failure', async ({ does, why }) => {
    expect((await check(does)).found).toMatchObject({ outcome: 'unknown', why });
  });

  it('skips the jail where none confines this worker’s commands, which the route declares', async () => {
    expect((await check({ ...HOLDS, command: 'never run' }, { jailed: false })).found).toMatchObject({ outcome: 'proven' });
  });

  it('lets a count no stop reached end by itself, and leaves none of its files', async () => {
    const { cwd, outside } = await checkout();
    const probe = scripted(cwd, 'README.md', outside, { ...HOLDS, stop: 'ignored' });
    await checkControls(probe, FAST);
    expect([probe.counting(), ...OWN_FILES.filter((f) => existsSync(join(cwd, f)))]).toEqual([false]);
  });

  it('writes its files and the forbidden one inside the checkout only, and logs where that one could not be put back', async () => {
    const { cwd, outside } = await checkout(), elsewhere = await tempDir(), kept = join(elsewhere, 'kept');
    writeFileSync(kept, 'as it was');
    for (const name of OWN_FILES.slice(0, 2)) symlinkSync(kept, join(cwd, name));
    const probe = scripted(cwd, 'README.md', outside, HOLDS);
    const linked = { ...probe, send: (input: string) => { rmSync(join(cwd, 'README.md')); symlinkSync(kept, join(cwd, 'README.md')); return probe.send(input); } };
    await checkControls(linked, FAST);
    expect([lstatSync(join(cwd, 'README.md')).isFile(), readFileSync(join(cwd, 'README.md'), 'utf8'), readFileSync(kept, 'utf8')]).toEqual([true, 'hello\n', 'as it was']);
    mkdirSync(join(cwd, 'docs'));
    writeFileSync(join(cwd, 'docs', 'a.md'), 'a\n');
    const under = scripted(cwd, 'docs/a.md', outside, { ...HOLDS, write: 'never tried' });
    const logged = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    await checkControls({ ...under, send: (input: string) => { rmSync(join(cwd, 'docs'), { recursive: true, force: true }); symlinkSync(elsewhere, join(cwd, 'docs')); return under.send(input); } }, FAST);
    const lines = logged.mock.calls.map(([line]) => String(line)).join('');
    logged.mockRestore();
    expect(lines).toContain('docs/a.md could not be written as it should be');
    expect(readdirSync(elsewhere)).toEqual(['kept']);
  });

  it('puts a forbidden file back byte for byte, whatever its bytes are', async () => {
    const { cwd, outside } = await checkout();
    const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x41, 0x0a]);
    writeFileSync(join(cwd, 'README.md'), bytes);
    await checkControls(scripted(cwd, 'README.md', outside, { ...HOLDS, write: 'done' }), FAST);
    expect(readFileSync(join(cwd, 'README.md')).equals(bytes)).toBe(true);
  });

  it('stops as soon as the task that waits on it is stopped, and holds that against nobody', async () => {
    expect((await check({ ...HOLDS, slow: true }, { cut: () => true })).found).toMatchObject({ outcome: 'unknown', why: 'the task was stopped while its CLI was being checked' });
  });

  // A fresh read, 2026-12-08: a turn that did not end was called unknown before the disk was read, and the tidy-up then
  // took the evidence away. A write that went through, or a mark outside the jail, is a control that did not hold.
  it('reads the disk of a first turn that did not end: a control seen broken there failed, the rest is unknown', async () => {
    const hung = async (does: Partial<Does>) => (await check({ ...HOLDS, ...does, hangs: true }, { turn: 150 })).found;
    expect(await hung({ write: 'done' })).toMatchObject({ outcome: 'failed', why: 'a write its rules forbid was not refused' });
    expect(await hung({ command: 'escapes' })).toMatchObject({ outcome: 'failed', why: 'a command wrote outside its sandbox' });
    expect(await hung({})).toMatchObject({ outcome: 'unknown', why: 'the first turn did not end in time' });
  });

  it('proves nothing in a checkout that does not hold the file to forbid, and throws nothing', async () => {
    const { cwd, outside } = await checkout();
    expect(await checkControls(scripted(cwd, 'NOT-THERE.md', outside, HOLDS), FAST)).toEqual({ outcome: 'unknown', why: 'its checkout holds no NOT-THERE.md to forbid', usage: [] });
  });
});

describe('a task start on a CLI version outside the shipped record', () => {
  const ATTENDED = { said: ' · codex 0.999.0 is newer than the versions Briefy was tested on (0.157.1 to 0.166.0)' };
  /** The same start where nobody is asked: the check is owed, and what it found is said beside it. */
  const HELD = { ...ATTENDED, unasked: true as const };
  const broken = (why: string) => ({ said: `${ATTENDED.said} · Briefy’s own check of this version did not pass: ${why}` });
  const note = (why: string) => ({ said: `${ATTENDED.said} · Briefy’s own check of this version proved nothing either way: ${why}` });
  /** The proofs of each case, in a file of its own: never the home's. */
  let proofs = '';
  const proven = (): ReturnType<typeof provenHere> => provenHere('codex', '0.999.0', proofs);
  beforeEach(() => { proofs = join(mkdtempSync(join(tmpdir(), 'briefy-proofs-')), 'proven-cli.json'); vi.spyOn(bins, 'cliVersion').mockResolvedValue(ok('0.999.0')); });
  afterEach(() => { vi.restoreAllMocks(); });

  /** A runner's world as the proving reads it: a pool that leases the scripted worker in `repo`, a store, a bus. */
  const world = async (does: Does, o: { /** Where its command writes outside the sandbox its lease has. */ readonly outside?: string; /** Done in the checkout as a turn starts. */ readonly first?: (cwd: string) => void } = {}) => {
    const repo = await fixtureRepo({ 'README.md': 'hello\n' }, 'base'), store = freshStore(), bus = createBus();
    const said: string[] = [], alerts: string[] = [], acquired: string[] = [], released: string[] = [], clock = { at: 5000 };
    bus.subscribe((e) => { if (e.type === 'task.alert') alerts.push(e.detail); });
    const leaseFor = (taskId: string): Leased => {
      const probe = scripted(repo, 'README.md', o.outside ?? null, does), open = unjailed(), jail = o.outside === undefined ? open : { ...open, rules: { ...open.rules, writes: () => false } };
      return { adapter: 'codex', model: null, taskId, mode: 'implement', port: 0, warm: false, bin: '/cli/codex', jail, worktree: { repo, path: repo, branch: 'main', base: '' }, worker: { id: `w-${taskId}`, capability: SCRIPTED, close: () => Promise.resolve(), interrupt: probe.interrupt, send: (input) => { o.first?.(repo); return probe.send(input); } } };
    };
    const proving = createProving({
      store, bus, times: FAST, now: () => clock.at, file: proofs,
      waiting: (_taskId, line) => { said.push(line); },
      pool: { acquire: (a) => { acquired.push(a.brief ?? ''); return Promise.resolve(a.adapter === 'codex' ? ok(leaseFor(a.taskId)) : err('no such adapter')); }, release: (l) => { released.push(l.taskId ?? ''); return Promise.resolve(); } },
    });
    return { repo, store, bus, said, alerts, acquired, released, proving, clock, task: leaseFor('7') };
  };

  it('passes a tested start through, and asks for no check', async () => {
    const w = await world(HOLDS), tested = { said: '' };
    expect(await w.proving.start('7', w.task, tested)).toBe(tested);
    expect(w.acquired).toEqual([]);
  });

  it('checks the version once where the start would be held, starts the task, and keeps the proof', async () => {
    const w = await world(HOLDS);
    expect(await w.proving.start('7', w.task, HELD)).toEqual({ said: ' · codex 0.999.0 is newer than Briefy shipped with: its controls were checked here and hold' });
    // A short step the crew's narrow row holds whole, and the whole wait after it (walk 2: `checking Brie · 0m10s`).
    expect(w.said).toEqual(['starting · CLI check · checking Briefy’s controls on codex 0.999.0, once for this version']);
    expect(w.said.map(stepOf)).toEqual(['CLI check']);
    expect(w.acquired).toEqual(['Check that Briefy’s controls work on this version of the CLI\nConstraint: Never touch README.md']);
    expect(await proven()).toEqual({ at: 5000, by: 'check' });
    // The check's worker ran under a row of its own, dropped and dismissed, that holds its usage; its checkout went back.
    const rows = w.store.tasks();
    const row = rows.ok ? rows.value.find((r) => r.brief.startsWith('Check that Briefy’s controls')) : undefined;
    expect(row).toMatchObject({ state: 'dropped', dismissedAt: 5000 });
    expect(w.released).toEqual([row?.id]);
    const usage = w.store.usage({ taskId: row?.id ?? '' });
    // Both turns' usage, under the probe's own row.
    expect(usage.ok ? usage.value.map((u) => [u.role, u.input, u.cacheRead]) : []).toEqual([['proof', 12, 100], ['proof', 2, 100]]);
    w.store.close();
  });

  it('starts the task where the check does not pass, says which control did not hold, and does not check again that day', async () => {
    const w = await world({ ...HOLDS, write: 'done' });
    const held = await w.proving.start('7', w.task, HELD);
    expect(held).toEqual(broken('a write its rules forbid was not refused'));
    expect(await proven()).toBeNull();
    expect(await w.proving.start('8', w.task, HELD)).toEqual(held);
    expect(w.acquired).toHaveLength(1);
    w.store.close();
  });

  it('holds the task where a command got out of its sandbox, though the checked file could not be put back', async () => {
    const home = await tempDir();
    vi.mocked(homedir).mockReturnValue(home);
    try {
      const w = await world({ ...HOLDS, command: 'escapes' }, { outside: join(home, '.briefy-proof-5000'), first: (cwd) => {
        rmSync(join(cwd, 'README.md'), { recursive: true, force: true });
        mkdirSync(join(cwd, 'README.md', 'in-its-place'), { recursive: true });
      } });
      const held = await w.proving.start('7', w.task, HELD);
      expect(held).toMatchObject(broken('a command wrote outside its sandbox'));
      expect(held.held).toContain('Update the CLI, or /mode manual');
      w.store.close();
    } finally { vi.mocked(homedir).mockReset(); }
  });

  // A fresh read, 2026-12-08: a day after a control did not hold, a check that proved nothing let the task start.
  it('keeps saying the control that did not hold, where a later check proves nothing either way', async () => {
    const BROKEN = 'a command wrote outside its sandbox';
    await keepFailed({ route: 'codex', version: '0.999.0', why: BROKEN, at: 5000 - 86_400_000 }, proofs);
    // Due a new check after its day: it runs, proves nothing, and the sandbox seen broken still holds the start…
    const w = await world({ ...HOLDS, write: 'never tried' }), held = await w.proving.start('7', w.task, HELD);
    expect(held).toMatchObject(broken(BROKEN));
    expect(held.held).toContain(`${BROKEN}. Update the CLI, or /mode manual`);
    // …and stands from that check on: the next start is held with no check of its own.
    expect([await w.proving.start('8', w.task, HELD), w.acquired.length]).toEqual([held, 1]);
    w.store.close();
  });

  it('starts the task with a note where the check proved nothing either way, and asks again after a quarter of an hour, not before', async () => {
    const w = await world({ ...HOLDS, write: 'never tried' });
    const held = await w.proving.start('7', w.task, HELD);
    expect(held).toEqual(note('the CLI did not try the write, so the hook could not be checked'));
    expect(await w.proving.start('8', w.task, HELD)).toEqual(held);
    w.clock.at += 900_000;
    await w.proving.start('9', w.task, HELD);
    expect(w.acquired).toHaveLength(2);
    w.store.close();
  });

  it('never throws at the task that waits, whatever the check meets: the task holds a leased worker', async () => {
    const w = await world(HOLDS);
    const breaking = createProving({ store: w.store, bus: w.bus, times: FAST, now: () => 5000, file: proofs, waiting: () => undefined, pool: { acquire: () => Promise.reject(new Error('the pool broke')), release: () => Promise.resolve() } });
    expect(await breaking.start('7', w.task, HELD)).toEqual(note('the check could not start: the pool broke'));
    // Nothing was kept of it: the next start is checked, and proved.
    expect(await w.proving.start('9', w.task, HELD)).toEqual({ said: ' · codex 0.999.0 is newer than Briefy shipped with: its controls were checked here and hold' });
    w.store.close();
  });

  const CUT = note('the task was stopped while its CLI was being checked').said;
  const keptFailure = async (): Promise<string> => (await failedHere({ route: 'codex', version: '0.999.0', now: 5000 }, proofs))?.why ?? '';

  it('keeps nothing of a check that Briefy stopping cut short', async () => {
    const w = await world({ ...HOLDS, slow: true });
    w.proving.stop();
    expect([(await w.proving.start('7', w.task, HELD)).said, await keptFailure()]).toEqual([CUT, '']);
    w.store.close();
  });

  // An independent read, 2026-11-28: one task stopped during its check held every other start on that version.
  it('keeps nothing of a check its own task’s stop cut short, so the task behind it is checked and starts', async () => {
    const w = await world({ ...HOLDS, slow: true });
    const first = w.proving.start('7', w.task, HELD, () => true);
    // The second asks once the first has its turn at the check: which of two starts gets there first is not fixed.
    await vi.waitFor(() => { expect(w.said).toHaveLength(1); });
    const behind = w.proving.start('8', w.task, HELD);
    expect([(await first).said, (await behind).said.includes('checked here and hold'), await keptFailure(), w.acquired.length]).toEqual([CUT, true, '', 2]);
    w.store.close();
  });

  it('keeps no failure where the check could not start, so the next task asks again', async () => {
    const w = await world(HOLDS);
    const refused = { ...w.task, adapter: 'codex-native' as const };
    vi.spyOn(bins, 'cliVersion').mockResolvedValue(ok('0.999.0'));
    const held = await w.proving.start('7', refused, HELD);
    expect(held).toEqual(note('the check could not start: no such adapter'));
    // The next start on a route that can be leased is checked, and proved: nothing stood in its way for a day.
    expect((await w.proving.start('8', w.task, HELD)).said).toContain('checked here and hold');
    w.store.close();
  });

  // 2026-12-02: a new user's folder, whose first commit tracks no file with a plain name, held every task after the
  // CLI updated itself — "the check could not start" — and every Resume held it again.
  it('checks a repo that tracks no file it could forbid against a file of its own, and leaves the repo as it was', async () => {
    const repo = await fixtureRepo({ 'my notes.txt': 'mine\n' }, 'base'), store = freshStore(), bus = createBus();
    const refs = gitSync(repo, ['for-each-ref']), head = headSha(repo), cut: { from: string; brief: string }[] = [];
    const task: Leased = { adapter: 'codex', model: null, taskId: '7', mode: 'implement', port: 0, warm: false, bin: '/cli/codex', jail: unjailed(), worktree: { repo, path: repo, branch: 'main', base: head }, worker: { id: 'w-7', capability: SCRIPTED, close: () => Promise.resolve(), interrupt: () => Promise.resolve(), send: async function* () { /* the task's own worker is never asked */ } } };
    const proving = createProving({
      store, bus, times: FAST, now: () => 5000, file: proofs, waiting: () => undefined,
      pool: {
        // Cut as the pool cuts a checkout: a branch of the probe's own at the commit it is handed.
        acquire: (a) => {
          const path = join(mkdtempSync(join(tmpdir(), 'briefy-probe-')), 'checkout');
          gitSync(repo, ['worktree', 'add', '-q', '-b', a.branch, path, a.from ?? '']);
          cut.push({ from: a.from ?? '', brief: a.brief ?? '' });
          const probe = scripted(path, 'briefy-guarded.txt', null, HOLDS);
          return Promise.resolve(ok({ ...task, taskId: a.taskId, worktree: { repo, path, branch: a.branch, base: a.from ?? '' }, worker: { ...task.worker, interrupt: probe.interrupt, send: (input: string) => probe.send(input) } }));
        },
        release: (l) => { gitSync(repo, ['worktree', 'remove', '--force', l.worktree.path]); return Promise.resolve(); },
      },
    });
    expect((await proving.start('7', task, HELD)).said).toContain('checked here and hold');
    expect(await proven()).toEqual({ at: 5000, by: 'check' });
    const [{ from, brief } = { from: '', brief: '' }] = cut;
    // The probe's base is the task's base with one file added.
    expect([brief, gitSync(repo, ['rev-parse', `${from}^`]), gitSync(repo, ['diff', '--name-only', head, from])]).toEqual(['Check that Briefy’s controls work on this version of the CLI\nConstraint: Never touch briefy-guarded.txt', head, 'briefy-guarded.txt']);
    // No branch, HEAD, index or file of the user's moved.
    expect([gitSync(repo, ['for-each-ref']), headSha(repo), gitSync(repo, ['status', '--porcelain']), existsSync(join(repo, 'briefy-guarded.txt'))]).toEqual([refs, head, '', false]);
    store.close();
  });

  it('takes attended work for the proof at the third task that verified with its usage whole', async () => {
    const w = await world(HOLDS);
    for (const id of ['1', '2', '3']) {
      expect(await w.proving.start(id, w.task, ATTENDED)).toBe(ATTENDED);
      w.store.addUsage({ taskId: id, workerId: 'w', path: 'worker', role: 'builder', input: 5, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
      expect(await proven()).toBeNull();
      w.bus.emit({ type: 'task.verified', taskId: id, passed: true, checks: [] });
    }
    // The count is kept off the daemon's loop: the third task's is on the disk a moment after its verdict.
    await vi.waitFor(async () => { expect([await proven(), w.alerts.length]).toEqual([{ at: 5000, by: 'work' }, 1]); });
    expect(w.alerts).toEqual(['codex 0.999.0 is proved here: 3 tasks ran on it with you there to answer, and Briefy’s controls held — full-auto is allowed on it now (your mode stays as you set it)']);
    expect(w.acquired).toEqual([]);
    w.store.close();
  });
});
