// The `.gitignore` a folder gets before its first commit.
//
// The point is not tidiness. A first commit is `git add -A`, and what it takes it takes for ever — so the
// ignore file is written *first*, and the card's numbers are counted with it already in force. What the
// developer approves is what lands, not what we hoped would land.
import { BULK_DIRS, NOISE_FILES } from './secrets.js';

/** The manifest that names an ecosystem, and the lines that ecosystem needs on top of the common ones. */
const ECOSYSTEMS: readonly (readonly [string, readonly string[]])[] = [
  ['package.json', ['node_modules/', 'dist/', 'build/', '.next/', '.turbo/', 'coverage/', '*.tsbuildinfo']],
  ['pyproject.toml', ['__pycache__/', '.venv/', 'venv/', '*.egg-info/', '.pytest_cache/', '.mypy_cache/']],
  ['requirements.txt', ['__pycache__/', '.venv/', 'venv/', '*.egg-info/', '.pytest_cache/']],
  ['Cargo.toml', ['target/']],
  ['go.mod', ['bin/']],
  ['pom.xml', ['target/']],
  ['Gemfile', ['.bundle/', 'vendor/bundle/']],
  ['composer.json', ['vendor/']],
];

/** Every manifest this knows, for the caller that only wants to ask which are present. */
export const MANIFEST_NAMES: readonly string[] = ECOSYSTEMS.map(([name]) => name);

/** Always, whatever the folder is: the things that are a mistake in every ecosystem. Secrets lead, because they
 *  are the reason this file is written before the commit rather than after it. */
const ALWAYS: readonly string[] = ['.env', '.env.*', '!.env.example', '*.pem', '*.key', '*.p12', 'id_rsa', 'id_ed25519', '.netrc', ...NOISE_FILES];

const BRIEFY_MARK = '# briefy — generated before the first commit; edit freely, briefy will not rewrite it';

const unique = (lines: readonly string[]): readonly string[] => [...new Set(lines)];

/** The ignore file for a folder, from the manifests it actually holds. Directories seen in the folder that are
 *  known bulk are added even when no manifest explains them — a `node_modules` with no `package.json` beside it
 *  is still 12,000 files nobody meant to commit. */
export const ignoreFor = (found: { readonly manifests: readonly string[]; readonly dirs: readonly string[] }): string => {
  const byManifest = ECOSYSTEMS.filter(([name]) => found.manifests.includes(name)).flatMap(([, lines]) => lines);
  const seenBulk = found.dirs.filter((d) => BULK_DIRS.includes(d)).map((d) => `${d}/`);
  const lines = unique([...ALWAYS, ...byManifest, ...seenBulk]);
  return [BRIEFY_MARK, ...lines, ''].join('\n');
};
