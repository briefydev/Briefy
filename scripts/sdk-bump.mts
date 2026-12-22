// `bun scripts/sdk-bump.mts [--message <file>]`: the vendor SDKs Briefy ships on, moved to their latest releases — a
// vendor ships a model to its newest CLI first, and two of the SDKs carry one. Each package's latest is asked of the
// registry; each newer than its pin is written exact into package.json and the lockfile alone (`--package-lock-only
// --ignore-scripts`: no package is unpacked and none of their code runs). Where a moved SDK carries a CLI outside its
// route's tested range, that range is widened in `adapter.ts TESTED_ON` and the docs' table, so the change can be
// offered at all; the message names each such SDK, and the pull request's checks and review are what test it.
// The commit's message goes to the file `--message` names. Nothing newer, nothing written.
// The daily job runs it (`.github/workflows/sdks.yml`); so can anyone, on a checkout.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newer } from '../src/core/update-check.js';
import { carriedVersion, SDKS, type Sdk } from '../src/providers/sdks.js';
import { rangeOf, TESTED_ON, type AdapterId, type TestedOn } from '../src/workers/adapter.js';

const ASK_MS = 60_000;
const INSTALL_MS = 300_000;
const ADAPTER = 'src/workers/adapter.ts';
const DOCS = 'docs/how-it-works.md';

/** What the bump asks of the outside: each package's latest version, one release's manifest, and the lockfile written. */
export type Registry = {
  readonly latest: (name: string) => string;
  readonly manifest: (name: string, version: string) => unknown;
  readonly install: (specs: readonly string[]) => void;
};
type Moved = Sdk & { readonly from: string; readonly to: string };
/** A moved SDK's carried CLI and its route's range: `cli` null where the new release's manifest names no version. */
type Carrying = { readonly sdk: Moved; readonly route: AdapterId; readonly at: readonly string[]; readonly cli: string | null; readonly before: TestedOn };
type Widened = Carrying & { readonly cli: string; readonly after: TestedOn };

/** The manifest's pins, read with no package of its own: the daily job runs this before any install (`sdks.yml`). */
const pinsIn = (manifest: unknown): Readonly<Record<string, string>> => {
  const deps: unknown = typeof manifest === 'object' && manifest !== null && 'dependencies' in manifest ? manifest.dependencies : null;
  return typeof deps === 'object' && deps !== null ? Object.fromEntries(Object.entries(deps).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
};

/** `range` grown just enough to take in `version`: the same range where it already does. */
const widen = (range: TestedOn, version: string): TestedOn => {
  if (newer(range.oldest, version)) return { ...range, oldest: version };
  return newer(version, range.newest) ? { ...range, newest: version } : range;
};

/** The CLI a moved SDK carries and its route's range; none for an SDK that carries no CLI. */
const carrying = (sdk: Moved, registry: Registry): readonly Carrying[] => {
  const before = sdk.carries === undefined ? undefined : TESTED_ON[sdk.carries.route];
  if (sdk.carries === undefined || before === undefined) return [];
  return [{ sdk, ...sdk.carries, cli: carriedVersion(registry.manifest(sdk.name, sdk.to), sdk.carries.at), before }];
};

/** The carried CLI outside its route's range, with the range that takes it in. */
const widened = (c: Carrying): readonly Widened[] => {
  if (c.cli === null) return [];
  const after = widen(c.before, c.cli);
  return after === c.before ? [] : [{ ...c, cli: c.cli, after }];
};

/** `text` with `before` replaced, refused unless `before` stands in it exactly once. */
const replaceOnce = (text: string, before: string, after: string, file: string): string => {
  const at = text.indexOf(before);
  if (at < 0 || text.includes(before, at + before.length)) throw new Error(`${file}: expected ${JSON.stringify(before)} exactly once`);
  return `${text.slice(0, at)}${after}${text.slice(at + before.length)}`;
};

/** A route's row as `TESTED_ON` writes it. */
const entry = (route: AdapterId, t: TestedOn): string =>
  `${/^[A-Za-z_$][\w$]*$/u.test(route) ? route : `'${route}'`}: { cli: '${t.cli}', oldest: '${t.oldest}', newest: '${t.newest}' }`;

/** Each widened range written into `TESTED_ON` and the docs' table, which `route-versions.test.ts` holds equal. */
const writeRanges = (root: string, ranges: readonly Widened[]): void => {
  const edit = (file: string, swap: (text: string, w: Widened) => string): void => {
    const path = join(root, file);
    writeFileSync(path, ranges.reduce(swap, readFileSync(path, 'utf8')));
  };
  edit(ADAPTER, (text, w) => replaceOnce(text, entry(w.route, w.before), entry(w.route, w.after), ADAPTER));
  edit(DOCS, (text, w) => replaceOnce(text, ` | ${rangeOf(w.before)} |\n`, ` | ${rangeOf(w.after)} |\n`, DOCS));
};

const message = (moved: readonly Moved[], ranges: readonly Widened[], unnamed: readonly Carrying[]): string => [
  'The vendor SDKs move to their latest releases',
  '',
  'The daily SDK job: a vendor ships a model to its newest CLI first, and',
  'two of these SDKs carry one.',
  ...moved.map((sdk) => `- ${sdk.label}: ${sdk.from} → ${sdk.to}`),
  ...(ranges.length === 0 ? [] : [
    '',
    'Outside the CLI versions Briefy was tested on, so this change widens',
    'their tested range with no run of its own behind it yet:',
    ...ranges.map((w) => `- ${w.sdk.label}: CLI ${w.cli}, tested on ${rangeOf(w.before)}`),
  ]),
  ...(unnamed.length === 0 ? [] : [
    '',
    'Their new manifests name no CLI version where Briefy reads it, so',
    'their tested range was left as it is:',
    ...unnamed.map((c) => `- ${c.sdk.label}: nothing at ${c.at.join(' → ')}`),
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
  const ranges = carried.flatMap(widened);
  writeRanges(root, ranges);
  registry.install(moved.map((sdk) => `${sdk.name}@${sdk.to}`));
  return message(moved, ranges, carried.filter((c) => c.cli === null));
};

/** The npm registry, read with `npm view`; the lockfile written with no package unpacked or run. */
const npm = (root: string): Registry => ({
  latest: (name) => execFileSync('npm', ['view', name, 'version'], { cwd: root, encoding: 'utf8', timeout: ASK_MS }).trim(),
  manifest: (name, version): unknown => JSON.parse(execFileSync('npm', ['view', `${name}@${version}`, '--json'], { cwd: root, encoding: 'utf8', timeout: ASK_MS })),
  install: (specs) => { execFileSync('npm', ['install', '--package-lock-only', '--save-exact', '--ignore-scripts', ...specs], { cwd: root, stdio: 'inherit', timeout: INSTALL_MS }); },
});

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '..');
  const said = bump(root, npm(root));
  const at = process.argv.indexOf('--message');
  const file = at < 0 ? undefined : process.argv[at + 1];
  if (said !== null && file !== undefined) writeFileSync(file, `${said}\n`);
  process.stdout.write(said === null ? 'the SDKs are on their latest releases\n' : `${said}\n`);
}
