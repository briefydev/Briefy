// `bun scripts/sdk-bump.mts [--message <file>] [--pins <file>]`: the vendor SDKs Briefy ships on, moved to their latest releases — a
// vendor ships a model to its newest CLI first, and two of the SDKs carry one. Each package's latest is asked of the
// registry; each newer than its pin is written exact into package.json and the lockfile alone (`--package-lock-only
// --ignore-scripts`: no package is unpacked and none of their code runs). A moved SDK that carries a CLI outside its
// route's tested range is named in the message, and the range is left as it is: only a recorded run on that CLI may
// widen `adapter.ts TESTED_ON`, and until one does, the request's range check stays red.
// The commit's message goes to the file `--message` names, and every SDK's pin after the bump, as JSON, to the file
// `--pins` names: the daily job tells an open request that already holds these versions by them. Nothing newer, nothing
// written.
// The daily job runs it (`.github/workflows/sdks.yml`); so can anyone, on a checkout.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newer } from '../src/core/update-check.js';
import { carriedVersion, SDKS, type Sdk } from '../src/providers/sdks.js';
import { rangeOf, TESTED_ON, type TestedOn } from '../src/workers/adapter.js';

const ASK_MS = 60_000;
const INSTALL_MS = 300_000;

/** What the bump asks of the outside: each package's latest version, one release's manifest, and the lockfile written. */
export type Registry = {
  readonly latest: (name: string) => string;
  readonly manifest: (name: string, version: string) => unknown;
  readonly install: (specs: readonly string[]) => void;
};
type Moved = Sdk & { readonly from: string; readonly to: string };
/** A moved SDK's carried CLI and its route's range: `cli` null where the new release's manifest names no version. */
type Carrying = { readonly sdk: Moved; readonly cli: string | null; readonly tested: TestedOn };
type Untested = Carrying & { readonly cli: string };

/** The manifest's pins, read with no package of its own: the daily job runs this before any install (`sdks.yml`). */
const pinsIn = (manifest: unknown): Readonly<Record<string, string>> => {
  const deps: unknown = typeof manifest === 'object' && manifest !== null && 'dependencies' in manifest ? manifest.dependencies : null;
  return typeof deps === 'object' && deps !== null ? Object.fromEntries(Object.entries(deps).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
};

/** The CLI a moved SDK carries and its route's range; none for an SDK that carries no CLI. */
const carrying = (sdk: Moved, registry: Registry): readonly Carrying[] => {
  const tested = sdk.carries === undefined ? undefined : TESTED_ON[sdk.carries.route];
  if (sdk.carries === undefined || tested === undefined) return [];
  return [{ sdk, cli: carriedVersion(registry.manifest(sdk.name, sdk.to), sdk.carries.at), tested }];
};

/** The carried CLI where it is older or newer than every version its route was tested on. */
const untested = (c: Carrying): readonly Untested[] =>
  c.cli !== null && (newer(c.tested.oldest, c.cli) || newer(c.cli, c.tested.newest)) ? [{ ...c, cli: c.cli }] : [];

const message = (moved: readonly Moved[], outside: readonly Untested[], unnamed: readonly Carrying[]): string => [
  'The vendor SDKs move to their latest releases',
  '',
  'The daily SDK job: a vendor ships a model to its newest CLI first, and',
  'two of these SDKs carry one.',
  ...moved.map((sdk) => `- ${sdk.label}: ${sdk.from} → ${sdk.to}`),
  ...(outside.length === 0 ? [] : [
    '',
    'Outside the CLI versions Briefy was tested on:',
    ...outside.map((u) => `- ${u.sdk.label}: CLI ${u.cli}, tested on ${rangeOf(u.tested)}`),
  ]),
  ...(unnamed.length === 0 ? [] : [
    '',
    'Their new manifests name no CLI version where Briefy reads it',
    '(`src/providers/sdks.ts`), so nothing says whether their CLI is one',
    'Briefy was tested on:',
    ...unnamed.map((c) => `- ${c.sdk.label}`),
  ]),
  ...(outside.length + unnamed.length === 0 ? [] : [
    '',
    'Their tested range is left as it is, so the range check in',
    '`src/workers/route-versions.test.ts` stays red on this request until',
    'a run on each new CLI is recorded in `TESTED_ON`',
    '(`src/workers/adapter.ts`) and the docs table, with what it proved,',
    'on this branch, or on main with this branch then updated from it.',
    'While this branch holds a commit the job did not make, newer releases',
    'wait until this request merges or closes.',
  ]),
  '',
  'The checks on this request run the gates on these versions, and nothing',
  'merges on its own. No login runs in CI: before merging, run',
  '`npm run drive:live` on a machine with your logins. The native Codex',
  'session keeps its own pinned build.',
].join('\n');

/** Moves the SDKs under `root` and returns the commit's message, or null where each is on its latest release. */
export const bump = (root: string, registry: Registry): string | null => {
  const pins = pinsIn(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')));
  const moved = SDKS.map((sdk) => ({ ...sdk, from: pins[sdk.name] ?? '', to: registry.latest(sdk.name) })).filter((sdk) => sdk.from !== '' && newer(sdk.to, sdk.from));
  if (moved.length === 0) return null;
  const carried = moved.flatMap((sdk) => carrying(sdk, registry));
  registry.install(moved.map((sdk) => `${sdk.name}@${sdk.to}`));
  return message(moved, carried.flatMap(untested), carried.filter((c) => c.cli === null));
};

/** The npm registry, read with `npm view`; the lockfile written with no package unpacked or run. */
const npm = (root: string): Registry => ({
  latest: (name) => execFileSync('npm', ['view', name, 'version'], { cwd: root, encoding: 'utf8', timeout: ASK_MS }).trim(),
  manifest: (name, version): unknown => JSON.parse(execFileSync('npm', ['view', `${name}@${version}`, '--json'], { cwd: root, encoding: 'utf8', timeout: ASK_MS })),
  install: (specs) => { execFileSync('npm', ['install', '--package-lock-only', '--save-exact', '--ignore-scripts', ...specs], { cwd: root, stdio: 'inherit', timeout: INSTALL_MS }); },
});

/** Each SDK's pin in the manifest under `root`, by name; one it does not pin is left out. */
const sdkPins = (root: string): Readonly<Record<string, string>> => {
  const pins = pinsIn(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')));
  return Object.fromEntries(SDKS.flatMap((sdk) => { const pinned = pins[sdk.name]; return pinned === undefined ? [] : [[sdk.name, pinned] as const]; }));
};

/** The file named after `flag` on the command line. */
const fileAfter = (flag: string): string | undefined => { const at = process.argv.indexOf(flag); return at < 0 ? undefined : process.argv[at + 1]; };

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..');
  const said = bump(root, npm(root));
  const file = fileAfter('--message'), pins = fileAfter('--pins');
  if (said !== null && file !== undefined) writeFileSync(file, `${said}\n`);
  if (said !== null && pins !== undefined) writeFileSync(pins, `${JSON.stringify(sdkPins(root))}\n`);
  process.stdout.write(said === null ? 'the SDKs are on their latest releases\n' : `${said}\n`);
}
