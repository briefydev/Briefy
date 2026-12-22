// What a first commit must never swallow without the developer seeing it named.
//
// This is a *working tree* question and it is not the jail's. `workers/jail.ts` denies a worker the developer's
// home — `.ssh`, `.aws`, `.zshrc` — which is a different list answering a different question, and E55 gates the
// exact strings it resolves to. Sharing one list between them would put that gate at risk to save four names
// that barely overlap, so they stay apart on purpose (R7 is about one *mechanism*, not one array).
//
// Why it exists at all: `git add -A` on a folder nobody looked at once committed a live `.env` and a private
// key (bugs.md row 4). A count does not stop that happening — "43 files" reads the same whether or not one of
// them is a key. Naming them does.

/** `bulk` is not dangerous, it is just enormous: the directories that make a first commit take minutes and a
 *  repository unusable. Separate from `secret` because the card says a different sentence about each. */
export type Risk = 'secret' | 'bulk';

/** Matched on the whole relative path, so `config/id_rsa` and `.env` both answer. */
const SECRET: readonly RegExp[] = [
  // …never the example everybody commits on purpose.
  /(^|\/)\.env(?!\.(?:example|sample|template)$)(\.|$)/u,
  /(^|\/)\.netrc$/u,
  /(^|\/)\.npmrc$/u,
  /(^|\/)\.pypirc$/u,
  /(^|\/)\.git-credentials$/u,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.|$)/u,
  /\.(pem|key|p12|pfx|keystore|jks)$/u,
  /(^|\/)[^/]*credentials[^/]*\.(json|toml|yaml|yml|ini)$/u,
  /(^|\/)service-account[^/]*\.json$/u,
  /(^|\/)\.aws\//u,
  /(^|\/)\.ssh\//u,
];

/** Directories nobody means to commit. Kept here beside the secrets because both answer "what does the card
 *  have to say out loud", and the ignore file is generated from the same two lists. */
export const BULK_DIRS: readonly string[] = [
  'node_modules', '.venv', 'venv', '__pycache__', 'target', 'dist', 'build', 'out', 'coverage',
  '.next', '.nuxt', '.turbo', '.parcel-cache', '.gradle', '.terraform', 'vendor', '.pytest_cache', '.mypy_cache',
];

/** Files that are noise in every ecosystem — the tail of a generated ignore file. */
export const NOISE_FILES: readonly string[] = ['.DS_Store', 'Thumbs.db', '*.log', '*.pyc', '*.class', '*.o'];

const bulk = new Set(BULK_DIRS);

/** What this path is, if it is anything. `null` is the ordinary case and the one the card stays quiet about. A secret
 *  is one wherever it sits: `vendor/.env` or `dist/id_rsa` is a secret before it is bulk. */
export const riskOf = (relPath: string): Risk | null => {
  if (SECRET.some((re) => re.test(relPath))) return 'secret';
  return relPath.split('/').some((seg) => bulk.has(seg)) ? 'bulk' : null;
};

/** A credential by its vendor's documented format, read off the value itself and never off a name: a model
 *  vendor's API key, a GitHub, Slack or AWS access key, a PEM private key. An `sk-` key's body is random, so it holds a
 *  digit or a capital, which a hyphenated name such as the class `sk-folding-cube` does not. */
const CREDENTIAL = String.raw`\b(?:sk-(?=[\w-]*[\dA-Z])[\w-]{12,}|gh[opsur]_\w{20,}|github_pat_\w{20,}|xox[abeoprs]-[\w-]{10,}|AKIA[0-9A-Z]{16})|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)`;
export const isCredential = (value: string): boolean => new RegExp(CREDENTIAL, 'u').test(value);

const SECRET_HIDDEN = '[secret hidden]';
/** `text` with every credential in it, by its format or as one of `held`, said as `[secret hidden]`; the words stay. */
export const credentialsHidden = (text: string, held: readonly string[]): string =>
  held.reduce((said, key) => said.replaceAll(key, SECRET_HIDDEN), text).replace(new RegExp(CREDENTIAL, 'gu'), SECRET_HIDDEN);
