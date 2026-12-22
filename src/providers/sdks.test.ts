// The SDKs the daily job moves: each one Briefy depends on, pinned exact — the job keeps them so — and each named in a
// commit message by words the history may carry. The job's own run, on a copy of the files it writes.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { bump, type Registry } from '../../scripts/sdk-bump.mjs';
import { readChecked } from '../core/json-file.js';
import { rangeOf } from '../workers/adapter.js';
import { onHost } from '../workers/jail-fixture.js';
import { pastVersion, testedRange } from '../workers/tested-fixture.js';
import { carriedVersion, SDKS } from './sdks.js';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const manifest = join(REPO, 'package.json');
const RECORD = ['src/workers/adapter.ts', 'docs/how-it-works.md'];
const FILES = ['package.json', ...RECORD];

describe('the SDKs the daily job moves', () => {
  it('are dependencies, each pinned to one exact version', async () => {
    const deps = (await readChecked(manifest, z.object({ dependencies: z.record(z.string(), z.string()) })))?.dependencies ?? {};
    for (const sdk of SDKS) expect(deps[sdk.name], sdk.name).toMatch(/^\d+\.\d+\.\d+$/u);
  });

  it('are named by words the commit hook lets through', () => {
    for (const sdk of SDKS) expect(sdk.label).not.toMatch(/claude|anthropic/iu);
  });

  it('carry each CLI for a route of its own, read from the keys of the SDK manifest', () => {
    const routes = SDKS.flatMap((sdk) => (sdk.carries === undefined ? [] : [sdk.carries.route]));
    expect(routes.toSorted()).toEqual(['claude-code', 'codex']);
    expect(carriedVersion({ dependencies: { '@openai/codex': '0.179.0' } }, ['dependencies', '@openai/codex'])).toBe('0.179.0');
    expect(carriedVersion({ dependencies: {} }, ['dependencies', '@openai/codex'])).toBeNull();
    expect(carriedVersion({ claudeCodeVersion: 7 }, ['claudeCodeVersion'])).toBeNull();
  });
});

describe('the daily job, on a copy of the files it writes', () => {
  const roots: string[] = [];
  afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
  const codex = testedRange('codex'), claude = testedRange('claude-code');
  const pins = z.object({ dependencies: z.record(z.string(), z.string()) }).parse(JSON.parse(readFileSync(manifest, 'utf8'))).dependencies;

  /** The job on a fresh copy: `latest` names the releases newer than the pins, `carries` what each one's manifest says. */
  const run = (latest: Readonly<Record<string, string>>, carries: Readonly<Record<string, unknown>>) => {
    const root = mkdtempSync(join(tmpdir(), 'sdk-bump-'));
    roots.push(root);
    for (const file of FILES) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      copyFileSync(join(REPO, file), join(root, file));
    }
    const installed: string[][] = [];
    const registry: Registry = {
      latest: (name) => latest[name] ?? pins[name] ?? '',
      manifest: (name) => carries[name] ?? {},
      install: (specs) => { installed.push([...specs]); },
    };
    const said = bump(root, registry);
    // The files of the tested record, in the code and the docs, that the run changed.
    const changed = RECORD.filter((file) => readFileSync(join(root, file), 'utf8') !== readFileSync(join(REPO, file), 'utf8'));
    return { said, installed, changed };
  };

  /** Both SDKs that carry a CLI, each one release past its pin. */
  const bothPast = (): Readonly<Record<string, string>> => ({
    '@openai/codex-sdk': pastVersion(pins['@openai/codex-sdk'] ?? ''),
    '@anthropic-ai/claude-agent-sdk': pastVersion(pins['@anthropic-ai/claude-agent-sdk'] ?? ''),
  });
  // What their new manifests say: each a CLI just past its range, or none at all.
  const [codexCli, claudeCli] = [pastVersion(codex.newest), pastVersion(claude.newest)];
  const PAST_RANGE = { '@openai/codex-sdk': { dependencies: { '@openai/codex': codexCli } }, '@anthropic-ai/claude-agent-sdk': { claudeCodeVersion: claudeCli } };
  const NAMES_NONE = { '@openai/codex-sdk': { dependencies: {} }, '@anthropic-ai/claude-agent-sdk': {} };

  // The tested record changes only with a run on the new CLI, so the job names it and the request's range check stays red.
  it('moves SDKs whose CLI is outside the tested range, leaves that range as it is, and names them', () => {
    const out = run(bothPast(), PAST_RANGE);
    expect(out.installed).toEqual([Object.entries(bothPast()).map(([name, version]) => `${name}@${version}`).toSorted()]);
    expect(out.changed).toEqual([]);
    expect(out.said?.split('\n')).toEqual(expect.arrayContaining([
      'The vendor SDKs move to their latest releases',
      `- the agent SDK and its CLI: CLI ${claudeCli}, tested on ${rangeOf(claude)}`,
      `- the codex SDK and its CLI: CLI ${codexCli}, tested on ${rangeOf(codex)}`,
      '`src/workers/route-versions.test.ts` stays red on this request until',
    ]));
    expect(out.said).not.toMatch(/claude|anthropic/iu);
  });

  // An older CLI than any tested is as untested as a newer one.
  it('names a CLI older than its range as outside it too', () => {
    const out = run({ '@openai/codex-sdk': pastVersion(pins['@openai/codex-sdk'] ?? '') }, { '@openai/codex-sdk': { dependencies: { '@openai/codex': '0.1.0' } } });
    expect(out.said).toContain(`- the codex SDK and its CLI: CLI 0.1.0, tested on ${rangeOf(codex)}`);
  });

  it('leaves the ranges as they are where the new CLI is inside them, and names none as outside', () => {
    const out = run({ '@openai/codex-sdk': pastVersion(pins['@openai/codex-sdk'] ?? ''), openai: pastVersion(pins['openai'] ?? '') }, { '@openai/codex-sdk': { dependencies: { '@openai/codex': codex.newest } } });
    expect(out.installed).toHaveLength(1);
    expect(out.changed).toEqual([]);
    expect(out.said).not.toContain('Outside the CLI versions');
    expect(out.said).not.toContain('stays red');
  });

  it('says so where a new manifest names no CLI version, and leaves its range as it is', () => {
    const out = run(bothPast(), NAMES_NONE);
    expect(out).toMatchObject({ changed: [] });
    // Each SDK named on a line of its own, with nothing more on it.
    for (const label of ['the agent SDK and its CLI', 'the codex SDK and its CLI']) expect(out.said).toContain(`\n- ${label}\n`);
    expect(out.said).toContain('stays red on this request');
  });

  // The job runs the repository's own commit hook on its message before anything is pushed; a message it refuses
  // opens no request. Each kind of note the bump can write, for each SDK that carries a CLI.
  onHost('writes a message the repository commit hook lets through, whatever its notes say', () => {
    for (const carries of [PAST_RANGE, NAMES_NONE]) {
      const out = run(bothPast(), carries);
      const file = join(roots.at(-1) ?? tmpdir(), 'sdk-bump.txt');
      writeFileSync(file, `${out.said ?? ''}\n`);
      const hook = spawnSync('sh', [join(REPO, '.githooks/commit-msg'), file], { cwd: REPO, encoding: 'utf8' });
      expect(hook.stderr, out.said ?? '').toBe('');
      expect(hook.status).toBe(0);
    }
  });

  it('writes and installs nothing where every SDK is on its latest release', () => {
    expect(run({}, {})).toMatchObject({ said: null, installed: [] });
  });
});
