// The SDKs the daily job moves: each one Briefy depends on, pinned exact — the job keeps them so — and each named in a
// commit message by words the history may carry. The job's own run, on a copy of the files it writes.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { bump, type Registry } from '../../scripts/sdk-bump.mjs';
import { readChecked } from '../core/json-file.js';
import { rangeOf } from '../workers/adapter.js';
import { pastVersion, testedRange } from '../workers/tested-fixture.js';
import { carriedVersion, SDKS } from './sdks.js';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const manifest = join(REPO, 'package.json');
const FILES = ['package.json', 'src/workers/adapter.ts', 'docs/how-it-works.md'];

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
  const codex = testedRange('codex'), claude = testedRange('claude-code'), native = testedRange('codex-native');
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
    const read = (file: string): string => readFileSync(join(root, file), 'utf8');
    return { said, installed, adapter: read('src/workers/adapter.ts'), docs: read('docs/how-it-works.md') };
  };

  it('moves SDKs whose CLI is outside the tested range, widens that range in the code and docs, and names them', () => {
    const [codexCli, claudeCli] = [pastVersion(codex.newest), pastVersion(claude.newest)];
    const out = run(
      { '@openai/codex-sdk': pastVersion(pins['@openai/codex-sdk'] ?? ''), '@anthropic-ai/claude-agent-sdk': pastVersion(pins['@anthropic-ai/claude-agent-sdk'] ?? '') },
      { '@openai/codex-sdk': { dependencies: { '@openai/codex': codexCli } }, '@anthropic-ai/claude-agent-sdk': { claudeCodeVersion: claudeCli } },
    );
    expect(out.installed).toEqual([[`@anthropic-ai/claude-agent-sdk@${pastVersion(pins['@anthropic-ai/claude-agent-sdk'] ?? '')}`, `@openai/codex-sdk@${pastVersion(pins['@openai/codex-sdk'] ?? '')}`]]);
    expect(out.adapter).toContain(`  codex: { cli: 'codex', oldest: '${codex.oldest}', newest: '${codexCli}' },\n`);
    expect(out.adapter).toContain(`  'claude-code': { cli: 'claude', oldest: '${claude.oldest}', newest: '${claudeCli}' },\n`);
    expect(out.docs).toContain(`| Codex worker | ${codex.oldest} to ${codexCli} |\n`);
    expect(out.docs).toContain(`| The other vendor's CLI worker, on its plan | ${claude.oldest} to ${claudeCli} |\n`);
    // The native session's pinned build is no SDK's to move.
    expect(out.adapter).toContain(`  'codex-native': { cli: 'codex', oldest: '${native.oldest}', newest: '${native.newest}' },\n`);
    expect(out.docs).toContain(`| Codex worker, native session | ${rangeOf(native)} |\n`);
    expect(out.said?.split('\n')).toEqual(expect.arrayContaining([
      'The vendor SDKs move to their latest releases',
      `- the agent SDK and its CLI: CLI ${claudeCli}, tested on ${rangeOf(claude)}`,
      `- the codex SDK and its CLI: CLI ${codexCli}, tested on ${rangeOf(codex)}`,
    ]));
    expect(out.said).not.toMatch(/claude|anthropic/iu);
  });

  it('leaves the ranges as they are where the new CLI is inside them, and names none as outside', () => {
    const out = run({ '@openai/codex-sdk': pastVersion(pins['@openai/codex-sdk'] ?? ''), openai: pastVersion(pins['openai'] ?? '') }, { '@openai/codex-sdk': { dependencies: { '@openai/codex': codex.newest } } });
    expect(out.installed).toHaveLength(1);
    expect(out.adapter).toBe(readFileSync(join(REPO, 'src/workers/adapter.ts'), 'utf8'));
    expect(out.docs).toBe(readFileSync(join(REPO, 'docs/how-it-works.md'), 'utf8'));
    expect(out.said).not.toContain('Outside the CLI versions');
  });

  it('says so where a new manifest names no CLI version, and leaves its range as it is', () => {
    const out = run({ '@openai/codex-sdk': pastVersion(pins['@openai/codex-sdk'] ?? '') }, { '@openai/codex-sdk': { dependencies: {} } });
    expect(out.adapter).toBe(readFileSync(join(REPO, 'src/workers/adapter.ts'), 'utf8'));
    expect(out.said).toContain('- the codex SDK and its CLI: nothing at dependencies → @openai/codex');
  });

  it('writes and installs nothing where every SDK is on its latest release', () => {
    expect(run({}, {})).toMatchObject({ said: null, installed: [] });
  });
});
