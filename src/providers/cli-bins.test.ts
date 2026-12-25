// Which binary of a vendor CLI lists and runs (task row 63): the newer of the SDK's own and the developer's, read off
// what each says to `--version` — stand-in scripts here, so no vendor binary runs in a test.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import * as install from '../harness/install.js';
import { EMPTY_CATALOG, setCatalog, type Catalog } from './catalog.js';
import { claudeExecutable, cliVersion, codexBinary, commandIn, movedBins, newerOf, onPathAsync, versionIn } from './cli-bins.js';
import { stampOf } from './file-stamp.js';

// Where it really is: a package is found by its real path, and the two are compared as text.
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cli-bins-')));
/** A CLI that says `said` to `--version` on stdout, or on stderr where `onErr`. */
const cli = (name: string, said: string, onErr = false): string => {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\necho '${said}'${onErr ? ' >&2' : ''}\n`);
  chmodSync(file, 0o755);
  return file;
};
const SHIPPED = cli('shipped', '2.1.282 (Claude Code)');
const NEWER = cli('newer', '2.1.289 (Claude Code)');
const SAME = cli('same', '2.1.282 (Claude Code)');
const SILENT = cli('silent', 'no version here');
const NEXT_MAJOR = cli('next-major', '3.0.0 (Claude Code)');
const ON_ERR = cli('on-err', 'pi 0.73.1', true);

/** A CLI at `file` that says `version`, and counts beside itself each time it is asked. */
const counting = (file: string, version: string): string => {
  writeFileSync(file, `#!/bin/sh\necho x >> '${file}.asked'\necho '${version}'\n`);
  chmodSync(file, 0o755);
  return file;
};
const asks = (file: string): number => (existsSync(`${file}.asked`) ? readFileSync(`${file}.asked`, 'utf8').split('\n').filter((l) => l !== '').length : 0);

/** A machine no refresh has picked on: the SDK's CLI in its package beside a made-up copy of Briefy, and the
 *  developer's on a made-up PATH — both stand-ins that count their asks. */
const machine = (name: string, says: { readonly shipped: string; readonly own: string }): { readonly shipped: string; readonly own: string } => {
  const root = join(dir, name);
  const pkg = join(root, 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`);
  mkdirSync(pkg, { recursive: true });
  mkdirSync(join(root, 'bin'));
  writeFileSync(join(pkg, 'package.json'), '{}');
  vi.spyOn(install, 'runningFrom').mockReturnValue(root);
  vi.stubEnv('PATH', join(root, 'bin'));
  return { shipped: counting(join(pkg, 'claude'), says.shipped), own: counting(join(root, 'bin', 'claude'), says.own) };
};
const runs = (file: string): { readonly pathToClaudeCodeExecutable: string } => ({ pathToClaudeCodeExecutable: file });

afterAll(() => { rmSync(dir, { recursive: true, force: true }); });
afterEach(() => { setCatalog(EMPTY_CATALOG); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('finds only executable installed CLIs asynchronously, in PATH order', async () => {
  vi.stubEnv('PATH', dir);
  expect(await onPathAsync('newer')).toBe(NEWER);
  expect(await onPathAsync('absent')).toBeNull();
  const file = join(dir, 'not-executable');
  writeFileSync(file, '');
  expect(await onPathAsync('not-executable')).toBeNull();
  vi.stubEnv('PATH', join(dir, 'absent'));
  expect(await onPathAsync('newer', { PATH: dir })).toBe(NEWER);
});

it('finds the file a command typed in a folder runs: by every PATH entry, an empty or relative one from that folder, and never a folder of its name', async () => {
  const at = join(dir, 'typed'), held = join(at, 'held'), put = (file: string): string => { writeFileSync(file, '', { mode: 0o755 }); return file; };
  mkdirSync(join(held, 'tool'), { recursive: true });
  mkdirSync(join(at, 'node_modules', '.bin'), { recursive: true });
  const [here, bin] = [put(join(at, 'tool')), put(join(at, 'node_modules', '.bin', 'tool'))];
  expect(await Promise.all([`:${dir}`, 'node_modules/.bin', `${held}:node_modules/.bin`, held].map((PATH) => commandIn(at, 'tool', { PATH })))).toEqual([here, bin, bin, null]);
});

describe('a CLI’s version', () => {
  it('is read from where its digits start, on stdout or else stderr', async () => {
    expect(versionIn('codex-cli 0.160.0')).toBe('0.160.0');
    expect(versionIn('v10.2.3.4')).toBe('10.2.3');
    expect(await cliVersion(NEWER)).toEqual({ ok: true, value: '2.1.289' });
    expect(await cliVersion(ON_ERR)).toEqual({ ok: true, value: '0.73.1' });
  });

  // Task row 128: a node CLI's `--version` held every room's open 0.7 s; its file changes when it is updated.
  it('is asked once while its file stays as it is, and again once the file is replaced', async () => {
    const file = counting(join(dir, 'counting'), '1.2.3');
    expect([await cliVersion(file), await cliVersion(file)]).toEqual([{ ok: true, value: '1.2.3' }, { ok: true, value: '1.2.3' }]);
    expect(asks(file)).toBe(1);
    counting(file, '1.2.40');
    expect(await cliVersion(file)).toEqual({ ok: true, value: '1.2.40' });
    expect(asks(file)).toBe(2);
  });

  it('one that says none is an error that names the file', async () => {
    const said = await cliVersion(SILENT);
    expect(said.ok).toBe(false);
    if (!said.ok) expect(said.error).toContain(`${SILENT} --version did not say a version`);
  });
});

describe('the newer of the SDK’s CLI and the developer’s', () => {
  it('the developer’s only where it says a newer version — 0.149.1 refused a model 0.160.0 ran (2026-10-04)', async () => {
    expect(await newerOf(SHIPPED, NEWER)).toBe(NEWER);
    expect(await newerOf(NEWER, SHIPPED)).toBe(NEWER);
  });

  it('a tie, a new major, or a developer’s CLI that says no version, keeps the SDK’s: its code was built against it', async () => {
    expect(await newerOf(SHIPPED, SAME)).toBe(SHIPPED);
    expect(await newerOf(SHIPPED, NEXT_MAJOR)).toBe(SHIPPED);
    expect(await newerOf(SHIPPED, SILENT)).toBe(SHIPPED);
  });

  it('an SDK binary that says no version gives way; one of the two alone is the one there is', async () => {
    expect(await newerOf(SILENT, NEWER)).toBe(NEWER);
    expect(await newerOf(null, NEWER)).toBe(NEWER);
    expect(await newerOf(SHIPPED, null)).toBe(SHIPPED);
    expect(await newerOf(null, null)).toBeNull();
  });
});

describe('every spawn runs the binary the last refresh picked', () => {
  it('while it is still on the disk', () => {
    setCatalog({ ...EMPTY_CATALOG, bins: { claude: NEWER, codex: NEWER } });
    expect(codexBinary()).toEqual({ ok: true, value: NEWER });
    expect(claudeExecutable()).toEqual({ pathToClaudeCodeExecutable: NEWER });
  });

  it('a picked binary that is gone is the rule without a pick again, never a spawn of nothing', () => {
    // No codex on this PATH: the SDK's own is the one there is, and no version is asked of a vendor's binary here.
    vi.stubEnv('PATH', dir);
    setCatalog({ ...EMPTY_CATALOG, bins: { codex: join(dir, 'uninstalled') } });
    const bin = codexBinary();
    expect(bin.ok ? bin.value : '').not.toBe(join(dir, 'uninstalled'));
  });
});

// 2026-11-16: with no pick a spawn ran the SDK's by default — 2.1.289 beside an installed 2.1.325, which answers the
// newest model "400 … version 2.1.290 or newer is required".
describe('a spawn with no pick runs the newer of the two as well', () => {
  it('reads what each file last said, and starts no process for it', async () => {
    const m = machine('known', { shipped: '2.1.289 (Claude Code)', own: '2.1.325 (Claude Code)' });
    await Promise.all([cliVersion(m.shipped), cliVersion(m.own)]);
    expect([claudeExecutable(), claudeExecutable()]).toEqual([runs(m.own), runs(m.own)]);
    expect([asks(m.shipped), asks(m.own)]).toEqual([1, 1]);
    // Once a refresh has picked, its pick is the binary: the one its model list came from.
    setCatalog({ ...EMPTY_CATALOG, bins: { claude: m.shipped } });
    expect(claudeExecutable()).toEqual(runs(m.shipped));
  });

  it('keeps the SDK’s where the developer’s is the older one', async () => {
    const m = machine('older', { shipped: '2.1.325 (Claude Code)', own: '2.1.289 (Claude Code)' });
    await Promise.all([cliVersion(m.shipped), cliVersion(m.own)]);
    expect(claudeExecutable()).toEqual(runs(m.shipped));
  });

  // A spawn does not wait for a process. Yours updates itself; the SDK's is frozen where the package was installed.
  it('runs yours where a file has not said its version, and asks none for a spawn', async () => {
    const m = machine('unasked', { shipped: '2.1.325 (Claude Code)', own: '2.1.289 (Claude Code)' });
    expect([claudeExecutable(), claudeExecutable()]).toEqual([runs(m.own), runs(m.own)]);
    await cliVersion(m.own);
    expect(claudeExecutable()).toEqual(runs(m.own));
    expect([asks(m.shipped), asks(m.own)]).toEqual([0, 1]);
    // The refresh asks both (`pickNewest`); from then on a spawn with no pick takes the newer one by the rule.
    await cliVersion(m.shipped);
    expect(claudeExecutable()).toEqual(runs(m.shipped));
  });

  it('the second vendor’s CLI by the same rule', () => {
    const path = join(dir, 'codex-path');
    mkdirSync(path);
    const own = counting(join(path, 'codex'), 'codex-cli 0.166.0');
    vi.stubEnv('PATH', path);
    expect([codexBinary(), codexBinary()]).toEqual([{ ok: true, value: own }, { ok: true, value: own }]);
    expect(asks(own)).toBe(0);
  });
});

describe('the lists are asked again once a kept binary is not the one to run (2026-11-16)', () => {
  /** A catalog that kept `bin`, as the file it is now. */
  const listedOn = (bin: string): Catalog => ({ ...EMPTY_CATALOG, bins: { claude: bin }, stamps: { claude: stampOf(bin)?.stamp ?? '' } });

  it('no line while it is the file it was and the newer of the two; one once it is passed, changed or gone', async () => {
    const m = machine('moved', { shipped: '2.1.289 (Claude Code)', own: '2.1.325 (Claude Code)' });
    await Promise.all([cliVersion(m.shipped), cliVersion(m.own)]);
    const fits = listedOn(m.own);
    expect([movedBins(fits), movedBins(EMPTY_CATALOG)]).toEqual([[], []]);
    expect(movedBins(listedOn(m.shipped))).toEqual([`claude: ${m.own} is the newer of the two now`]);
    expect(movedBins({ ...EMPTY_CATALOG, bins: { claude: m.own } })).toEqual([`claude: no record of which ${m.own} was kept for it`]);
    counting(m.own, '2.2.0 (Claude Code)');
    expect(movedBins(fits)).toEqual([`claude: ${m.own} has changed since it was kept (now ${stampOf(m.own)?.stamp ?? ''})`]);
    rmSync(m.own);
    expect(movedBins(fits)).toEqual([`claude: ${m.own}, the binary kept for it, is gone`]);
  });

  // The SDK's kept on a tie, then yours updated itself: the pick between the two is made again.
  it('one once the other of the two has changed since it said its version, or the kept one is neither of them', async () => {
    const m = machine('passed', { shipped: '2.1.289 (Claude Code)', own: '2.1.289 (Claude Code)' });
    await Promise.all([cliVersion(m.shipped), cliVersion(m.own)]);
    expect(movedBins(listedOn(m.shipped))).toEqual([]);
    counting(m.own, '2.2.0 (Claude Code)');
    expect(movedBins(listedOn(m.shipped))).toEqual([`claude: ${m.own} has not said its version since it changed (now ${stampOf(m.own)?.stamp ?? ''})`]);
    const elsewhere = counting(join(dir, 'passed', 'elsewhere'), '2.1.325 (Claude Code)');
    expect(movedBins(listedOn(elsewhere))).toEqual([`claude: ${elsewhere} is neither the SDK's nor the one on the PATH here`]);
    expect(asks(elsewhere)).toBe(0);
  });
});
