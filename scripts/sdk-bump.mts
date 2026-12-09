// `bun scripts/sdk-bump.mts [--message <file>]` (task row 63): the vendor SDKs Briefy ships on, moved to their latest
// releases — a vendor ships a model to its newest CLI first, and two of the SDKs carry one (on 2026-10-04 the agent SDK's
// CLI had no Sonnet 5.5 and the codex SDK's was refused gpt-6.1-sol). Each package's latest is asked of the registry;
// each newer than its pin is written exact into package.json and the lockfile alone — `--package-lock-only
// --ignore-scripts`: no package is unpacked and none of their code runs — and the commit's message goes to the file
// `--message` names: one line per SDK moved, and the run on the logins no CI can make. Nothing newer, nothing written.
// The daily job runs it (`.github/workflows/sdks.yml`); so can anyone, on a checkout.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newer } from '../src/core/update-check.js';
import { SDKS } from '../src/providers/sdks.js';

const ROOT = join(import.meta.dirname, '..');
const ASK_MS = 60_000;
const INSTALL_MS = 300_000;

/** The manifest's pins, read with no package of its own: the daily job runs this before any install (`sdks.yml`). */
const pinsIn = (manifest: unknown): Readonly<Record<string, string>> => {
  const deps: unknown = typeof manifest === 'object' && manifest !== null && 'dependencies' in manifest ? manifest.dependencies : null;
  return typeof deps === 'object' && deps !== null ? Object.fromEntries(Object.entries(deps).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
};
const pins = pinsIn(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')));
const latest = (name: string): string => execFileSync('npm', ['view', name, 'version'], { cwd: ROOT, encoding: 'utf8', timeout: ASK_MS }).trim();

const moved = SDKS.map((sdk) => ({ ...sdk, from: pins[sdk.name] ?? '', to: latest(sdk.name) })).filter((sdk) => sdk.from !== '' && newer(sdk.to, sdk.from));
if (moved.length === 0) {
  process.stdout.write('the SDKs are on their latest releases\n');
} else {
  execFileSync('npm', ['install', '--package-lock-only', '--save-exact', '--ignore-scripts', ...moved.map((sdk) => `${sdk.name}@${sdk.to}`)], { cwd: ROOT, stdio: 'inherit', timeout: INSTALL_MS });
  const lines = moved.map((sdk) => `- ${sdk.label}: ${sdk.from} → ${sdk.to}`);
  const message = [
    'The vendor SDKs move to their latest releases',
    '',
    'The daily SDK job (task row 63): a vendor ships a model to its newest',
    'CLI first, and two of these SDKs carry one.',
    ...lines,
    '',
    'The gates ran on this commit. No login runs in CI: before merging, run',
    '`npm run drive:live` on a machine with your logins. R23 M17',
  ].join('\n');
  const at = process.argv.indexOf('--message');
  const file = at < 0 ? undefined : process.argv[at + 1];
  if (file !== undefined) writeFileSync(file, `${message}\n`);
  process.stdout.write(`${lines.join('\n')}\n`);
}
