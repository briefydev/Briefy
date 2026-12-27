import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { newer } from '../core/update-check.js';
import { err, ok } from '../core/result.js';
import * as install from '../harness/install.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import * as bins from '../providers/cli-bins.js';
import { NATIVE_RUNTIME_IDENTITY } from '../providers/native-runtime.js';
import { SDKS, carriedVersion } from '../providers/sdks.js';
import { rangeOf, TESTED_ON, type AdapterId } from './adapter.js';
import { codexAdapterFor } from './codex.js';
import { pastVersion, testedRange } from './tested-fixture.js';
import { binsOf } from './pool-room.js';
import { untestedOn, type Untested } from './route-versions.js';

afterEach(() => { vi.restoreAllMocks(); });
// The SDK routes' ranges, and a version just past the Codex exec route's newest, read from them.
const CODEX = testedRange('codex'), CLAUDE = testedRange('claude-code');
const PAST = pastVersion(CODEX.newest);
const NEWER = `codex ${PAST} is newer than the versions Briefy was tested on (${rangeOf(CODEX)})`;

// Plan scenario 12: each route names the CLI versions its controls were tested on, in one table.
describe('the CLI versions each route was tested on', () => {
  it('are declared for the four routes a task spawns a CLI on, oldest first', () => {
    expect(Object.keys(TESTED_ON).toSorted()).toEqual(['claude-code', 'claude-code-key', 'codex', 'codex-native']);
    for (const [route, t] of Object.entries(TESTED_ON)) expect(newer(t.oldest, t.newest), route).toBe(false);
  });

  it('hold the native session to the one build it pins, so moving the pin moves the fact', () => {
    expect(TESTED_ON['codex-native']).toEqual({ cli: 'codex', oldest: NATIVE_RUNTIME_IDENTITY.version, newest: NATIVE_RUNTIME_IDENTITY.version });
  });

  // The CLI an SDK carries is the version its own installed manifest names, so a new SDK family needs no new mapping.
  it.each(SDKS.flatMap((sdk) => (sdk.carries === undefined ? [] : [{ name: sdk.name, ...sdk.carries }])))('keep the CLI $name carries inside its tested range', ({ name, route, at }) => {
    const manifest: unknown = JSON.parse(readFileSync(new URL(`../../node_modules/${name}/package.json`, import.meta.url), 'utf8'));
    const tested = TESTED_ON[route];
    if (tested === undefined) throw new Error(`${name} needs a TESTED_ON range for ${route}`);
    const cli = carriedVersion(manifest, at) ?? '';
    const why = `${name} carries CLI '${cli}': it joins ${route}'s TESTED_ON range ${rangeOf(tested)} only with a recorded run on it`;
    expect(cli, why).toMatch(/^\d+\.\d+\.\d+$/u);
    expect([newer(tested.oldest, cli), newer(cli, tested.newest)], why).toEqual([false, false]);
  });

  it('match the table the docs print', () => {
    const sections = readFileSync(new URL('../../docs/how-it-works.md', import.meta.url), 'utf8').split('\n### ');
    const table = sections.find((part) => part.startsWith('The CLI versions each route was tested on')) ?? '';
    const printed = [...table.matchAll(/^\| ([^|]+) \| ([\d.]+(?: to [\d.]+)?) \|$/gmu)].map((m) => m[2]);
    const cell = (id: AdapterId): string => { const t = TESTED_ON[id]; return t === undefined ? '' : rangeOf(t); };
    // The docs' order: the exec worker, the native session, then the first vendor's CLI on its plan and on your key.
    expect(printed).toEqual((['codex', 'codex-native', 'claude-code', 'claude-code-key'] as const).map(cell));
  });
});

describe('what a task start makes of the CLI its worker was spawned on', () => {
  /** `nobody`: nobody is asked here (the runner's `nobodyAsked`, `never.ts nobodyAskedFor`). */
  const startOn = async (version: string | null, lease: Parameters<typeof untestedOn>[0], nobody = false): Promise<Untested> => {
    vi.spyOn(bins, 'cliVersion').mockResolvedValue(version === null ? err('it said nothing') : ok(version));
    return untestedOn(lease, () => nobody);
  };
  const SILENT: Untested = { said: '' };

  it('says nothing and holds nothing on a version inside its range, or for a worker that runs no CLI of its own', async () => {
    expect(await startOn('0.160.0', { adapter: 'codex', bin: '/cli/codex' }, true)).toEqual(SILENT);
    expect(await startOn('2.1.310', { adapter: 'claude-code', bin: '/cli/claude' }, true)).toEqual(SILENT);
    expect(await startOn(PAST, { adapter: 'codex-native', bin: '' }, true)).toEqual(SILENT);
    expect(await startOn('9.9.9', { adapter: 'raw-openai' }, true)).toEqual(SILENT);
    expect(await startOn('9.9.9', { adapter: 'gemini', bin: '/cli/gemini' }, true)).toEqual(SILENT);
  });

  it('says a newer or an older version is untested, in one sentence, where someone can answer', async () => {
    expect(await startOn(PAST, { adapter: 'codex', bin: '/cli/codex' })).toEqual({ said: ` · ${NEWER}` });
    expect(await startOn('2.1.289', { adapter: 'claude-code', bin: '/cli/claude' })).toEqual({ said: ` · claude 2.1.289 is older than the versions Briefy was tested on (${rangeOf(CLAUDE)})` });
    expect(await startOn('2.1.325', { adapter: 'claude-code-key', bin: '/cli/claude' })).toEqual({ said: ' · claude 2.1.325 is newer than the versions Briefy was tested on (2.1.296)' });
  });

  // 2026-12-08: a version Briefy has not seen holds no task by itself. Where nobody is asked the runner's check of it is
  // owed (`harness/route-proof.ts`), and what it found is said on the start line: it holds nothing either (2026-12-15).
  it('says the same sentence where nobody is asked, marks the check as owed, and holds nothing by itself', async () => {
    const start = await startOn(PAST, { adapter: 'codex', bin: '/cli/codex' }, true);
    expect(start).toEqual({ said: ` · ${NEWER}`, unasked: true });
  });

  it('treats a CLI that did not say its version as untested, rather than passing it', async () => {
    const unread = `the codex it runs did not say its version, so Briefy cannot tell whether it is one it was tested on (${rangeOf(CODEX)})`;
    expect(await startOn(null, { adapter: 'codex', bin: '/cli/codex' })).toEqual({ said: ` · ${unread}` });
    expect(await startOn(null, { adapter: 'codex', bin: '/cli/codex' }, true)).toEqual({ said: ` · ${unread}`, unasked: true });
    expect(bins.cliVersion).toHaveBeenCalledTimes(2);
    expect(bins.cliVersion).toHaveBeenCalledWith('/cli/codex');
  });
});

// 2026-11-17: the developer's codex 0.166.0 beside the exec SDK's own 0.160.0 held every unattended Codex exec task
// before its first turn. Where nobody can be asked, its spawn now runs the installed one inside the tested range.
describe('which codex a Codex exec task runs on, by whether anyone can be asked', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'route-codex-')));
  afterAll(() => { rmSync(root, { recursive: true, force: true }); });
  afterEach(() => { setCatalog(EMPTY_CATALOG); vi.unstubAllEnvs(); });
  /** A stand-in `codex` in `folder` that says `version`, so no vendor binary runs here. */
  const standIn = (folder: string, version: string): string => {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'codex'), `#!/bin/sh\necho 'codex-cli ${version}'\n`, { mode: 0o755 });
    return join(folder, 'codex');
  };
  /** A machine with two installs: the exec SDK's own codex in its package beside a made-up copy of Briefy, yours on the
   *  PATH, each asked its version once (as a refresh asks both), and yours the newer the refresh picked. */
  const machine = async (name: string, says: { readonly bundled: string; readonly yours: string }): Promise<{ readonly bundled: string; readonly yours: string }> => {
    const at = join(root, name), pkg = join(at, 'node_modules', '@openai', `codex-${process.platform}-${process.arch}`);
    vi.stubEnv('PATH', join(at, 'bin'));
    vi.spyOn(install, 'runningFrom').mockReturnValue(at);
    // Under its platform's target triple: one of the four the SDK's launcher spells.
    for (const triple of ['aarch64-apple-darwin', 'x86_64-apple-darwin', 'aarch64-unknown-linux-musl', 'x86_64-unknown-linux-musl']) standIn(join(pkg, 'vendor', triple, 'bin'), says.bundled);
    writeFileSync(join(pkg, 'package.json'), '{}');
    const bundled = bins.shippedCodex() ?? '', yours = standIn(join(at, 'bin'), says.yours);
    await Promise.all([bins.cliVersion(bundled), bins.cliVersion(yours)]);
    setCatalog({ ...EMPTY_CATALOG, bins: { codex: yours } });
    return { bundled, yours };
  };
  /** The lease a spawn records (`pool.ts`), and what the task's start makes of it (`tasks.ts`), with the same answer. */
  const startOn = async (o: { readonly nobody: boolean }): Promise<{ readonly lease: Parameters<typeof untestedOn>[0]; readonly start: Untested }> => {
    const lease = { adapter: 'codex' as const, ...binsOf(codexAdapterFor(null), { nobodyAsked: () => o.nobody }) };
    return { lease, start: await untestedOn(lease, () => o.nobody) };
  };

  it('runs the SDK’s own codex inside the range where nobody is asked, says which ran and why, and holds nothing', async () => {
    const m = await machine('inside', { bundled: '0.160.0', yours: PAST });
    expect(m.bundled).not.toBe('');
    const { lease, start } = await startOn({ nobody: true });
    expect(lease).toEqual({ adapter: 'codex', bin: m.bundled, passedOver: m.yours });
    expect(start).toEqual({ said: ` · ran codex 0.160.0 (${m.bundled}) rather than ${PAST} (${m.yours}): nobody is asked here, and this route's controls were tested on ${rangeOf(CODEX)}` });
  });

  it('keeps the selected one for a worker with no sandbox, where nobody is asked of any other', async () => {
    const m = await machine('open', { bundled: '0.160.0', yours: PAST }), nobodyAsked = (by?: { readonly open?: boolean | undefined }): boolean => by?.open !== true;
    expect([{ open: true }, {}].map((run) => binsOf(codexAdapterFor(null), { nobodyAsked, ...run }).bin)).toEqual([m.yours, m.bundled]);
  });

  it.each([
    { yours: '0.166.0', nobody: true, said: '' },
    { yours: '0.166.0', nobody: false, said: '' },
    { yours: PAST, nobody: false, said: ` · ${NEWER}` },
  ])('keeps the selected $yours with nobody=$nobody, warning only outside the range', async ({ yours, nobody, said }) => {
    const m = await machine(`${yours}-${String(nobody)}`, { bundled: '0.160.0', yours });
    const { lease, start } = await startOn({ nobody });
    expect(lease).toEqual({ adapter: 'codex', bin: m.yours });
    expect(start).toEqual({ said });
    expect(start.said.split(NEWER)).toHaveLength(said === '' ? 1 : 2);
  });

  it('still says #240’s sentence, its check owed, where no installed codex is inside the range', async () => {
    const m = await machine('outside', { bundled: '0.156.0', yours: PAST });
    const { lease, start } = await startOn({ nobody: true });
    expect(lease).toEqual({ adapter: 'codex', bin: m.yours });
    expect(start).toEqual({ said: ` · ${NEWER}`, unasked: true });
  });
});
