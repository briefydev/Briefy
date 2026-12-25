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

import { constants } from 'node:fs';
import { lstat, open, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { provenPublic } from './public-file.js';
import { attempt, tryCatch } from './result.js';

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

/** A credential by its vendor's published format, read off the value itself and never off a name, each with its real
 *  length and charset: `sk-ant-` API and admin keys, and that vendor's OAuth tokens (`sk-ant-oat01-`, `sk-ant-ort01-`,
 *  bounded below only, as the vendor's own CLI bounds them where it redacts); OpenAI's keys (carrying `T3BlbkFJ`, base64 for its name);
 *  OpenRouter's `sk-or-v1-` and 64 hex; DeepSeek's `sk-` and 32 hex; a GitHub token, a Slack token, an AWS access key id,
 *  a PEM private key; Stripe's secret and restricted keys (`sk_`, `rk_`; its publishable `pk_` is no secret); npm's `npm_`;
 *  a Google API key (`AIza`); GitLab's tokens, and their routable form with its length and checksum after a dot. A word that only starts like one (`sk-learn-pipeline-v2`) is none: a key with no published format
 *  is followed by where it came from (`Known`), never guessed from its shape. */
const GITLAB = String.raw`\bgl(?:(?:pat|dt|ft|ptt|soat|ffct|rct|rtr?)-(?:t[1-3]_)?[\w-]{20}|ptt-[\w-]{40}|oas-[\w-]{64}|agent-[\w-]{50}|imt-[0-9a-z]{20,25}|cbt-[0-9A-Za-z]{1,5}_[\w-]{20})(?![\w-])|\bgl(?:pat|dt|rct|rtr?|agent|wt|hcat)-[\w-]{23,300}\.(?:[0-9a-z]{2}\.)?[0-9a-z]{9}\b`;
const CREDENTIAL = String.raw`${GITLAB}|\bAIza[\w-]{35}(?![\w-])|\b(?:(?:sk_(?:org_)?|rk_)(?:live|test)_[A-Za-z0-9]{24,99}|npm_[A-Za-z0-9]{36,48}|sk-ant-(?:(?:api|admin)\d\d-[\w-]{93}AA|(?:oat|ort)\d\d-[\w-]{20,})|sk-(?:or-v1-[0-9a-f]{64}|[0-9a-f]{32})|sk-(?:(?:proj|svcacct|admin)-)?[\w-]{20,80}T3BlbkFJ[\w-]{20,80}|gh[opsur]_[A-Za-z0-9]{36}|github_pat_\w{82}|xox[abeoprs]-(?:\d+-)+[A-Za-z0-9]{24,64}|(?:AKIA|ASIA)[0-9A-Z]{16})\b|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)`;
/** The most a credential by its format runs before its match is settled: a PEM key's header line, a key's whole length
 *  (GitLab's routable token, the longest, runs to 333). */
const CREDENTIAL_SPAN = 512;
export const isCredential = (value: string): boolean => new RegExp(CREDENTIAL, 'u').test(value);

const SECRET_HIDDEN = '[secret hidden]';

/** **The forms a value is carried in**: as it is, percent-encoded as a URL or a form writes it (every byte past the
 *  unreserved set, or as `encodeURIComponent` leaves `!'()*`; hex in either case), and escaped inside a JSON string
 *  (with or without `\/`). Base64 and other encodings are not followed. */
const HEX = 16;
export const formsOf = (value: string): readonly string[] => {
  // A lone surrogate has no percent-encoded form; the value is still followed as it is.
  const encoded = attempt(() => encodeURIComponent(value)), uri = encoded.ok ? encoded.value : value, strict = uri.replace(/[!'()*]/gu, (c) => `%${c.charCodeAt(0).toString(HEX).toUpperCase()}`);
  const lower = (text: string): string => text.replace(/%[0-9A-F]{2}/gu, (hex) => hex.toLowerCase());
  const json = JSON.stringify(value).slice(1, -1);
  return [...new Set([uri, strict, lower(uri), lower(strict), json, json.replaceAll('/', '\\/'), value])];
};

/** **The passwords Briefy's own proxy gave out and still takes.** Known by value, as no format tells one, and no secret of
 *  the user's: a command that prints its own (a JVM says the options it was given) has read none. */
const passes = new Set<string>();
export const passGiven = (password: string): void => { passes.add(password); };
export const passEnded = (password: string | undefined): void => { if (password !== undefined) passes.delete(password); };

/** `text` with each of `values`, in each of its forms, and each password of the proxy's said as `[secret hidden]`. */
const valuesHidden = (text: string, values: readonly string[]): string =>
  [...values, ...passes].flatMap(formsOf).reduce((said, form) => said.replaceAll(form, SECRET_HIDDEN), text);

/** `text` with each password of the proxy's said as `[secret hidden]`. */
export const passesHidden = (text: string): string => valuesHidden(text, []);

/** `text` with every credential in it, by its format or as one of `held`, said as `[secret hidden]`; the words stay. */
export const credentialsHidden = (text: string, held: readonly string[]): string => valuesHidden(text, held).replace(new RegExp(CREDENTIAL, 'gu'), SECRET_HIDDEN);

/** **A secret by where its value came from**, whatever its format: a key Briefy holds, or a value of the person's
 *  environment that no worker is given, with the `variable` that held it. `said` names it without its value. `readOnly`:
 *  too short to look for in a text, so only a read of its variable counts. */
export type Known = { readonly said: string; readonly value: string; readonly variable?: string; readonly readOnly?: true };

/** **A value of the environment is a secret by where it came from only from 16 characters and with no space in it.**
 *  A shorter one turns up in ordinary text by chance (`hunter2`, a port, `development`), and one with a space is words,
 *  so following either would take ordinary files, output and code for secrets, and a variable holding one is most often
 *  a setting (`NODE_ENV`, `EDITOR`). Such a value is still never given to a worker; until its variable is said to hold a
 *  secret, it is neither followed nor its variable's read held, and one too short (`tooShort`) is never followed. */
export const FOLLOWED_CHARS = 16;
export const tooShort = (value: string): boolean => value.length < FOLLOWED_CHARS;
export const followable = (value: string): boolean => !tooShort(value) && !/\s/u.test(value);

let keptOut: readonly Known[] = [];
/** The person's environment values no worker is given (`workers/kept-out.ts`): learnt as the daemon starts and from
 *  each shell `briefy` is opened in. */
export const useKeptOut = (values: readonly Known[]): void => { keptOut = values; for (const heard of keptOutHeard) heard(); };
const keptOutHeard = new Set<() => void>();
/** Told after each change of them. */
export const onKeptOut = (heard: () => void): void => { keptOutHeard.add(heard); };
export const keptOutNow = (): readonly Known[] => keptOut;

const plain = (value: unknown): value is object => typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;
export const stringsIn = (value: unknown): readonly string[] =>
  typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(stringsIn) : plain(value) ? Object.values(value).flatMap(stringsIn) : [];

/** The first of `known` whose value, in any of its forms, a string of `value` holds, at any depth of a JSON-shaped value. */
export const knownIn = (value: unknown, known: readonly Known[]): Known | undefined => {
  const texts = stringsIn(value);
  return known.find((k) => formsOf(k.value).some((form) => texts.some((t) => t.includes(form))));
};

/** `text` with each of `known`, in any of its forms, said as `[secret hidden]`. */
export const knownSaidHidden = (text: string, known: readonly Known[]): string => valuesHidden(text, known.map((k) => k.value));

/** Whether `written` would put `[secret hidden]` over a file whose text `before` holds one of `known`: what reads back
 *  from it never held the value, so writing the placeholder back can only destroy it. */
export const hiddenOver = (before: string, written: string, known: readonly Known[]): boolean => written.includes(SECRET_HIDDEN) && knownIn(before, known) !== undefined;

/** `value` with each of `known` in its strings said as `[secret hidden]`, at any depth; everything else as it was. */
export const knownHidden = (value: unknown, known: readonly Known[]): unknown => {
  if (typeof value === 'string') return knownSaidHidden(value, known);
  if (Array.isArray(value)) return value.map((v) => knownHidden(v, known));
  return plain(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, knownHidden(v, known)])) : value;
};

/** What a file is searched for: these strings as they are, and with `formats`, a credential by its format too. */
type Sought = { readonly keys: readonly string[]; readonly formats?: boolean };
const found = (text: Buffer | string, sought: Sought): boolean =>
  sought.keys.some((key) => text.includes(key)) || (sought.formats === true && isCredential(typeof text === 'string' ? text : text.toString('latin1')));

const PIECE = 65_536;
/** Whether what git would commit at `path` holds what is `sought`: a link's own text, never what it points at; a plain
 *  file read a piece at a time, each with the last piece's tail so a match across two is found; nothing else at all. */
export const fileHolds = async (path: string, sought: Sought): Promise<boolean> => {
  if (sought.keys.length === 0 && sought.formats !== true) return false;
  const opened = await tryCatch(() => open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK));
  if (!opened.ok) {
    const link = await tryCatch(() => readlink(path));
    return link.ok && found(link.value, sought);
  }
  const file = opened.value;
  try {
    if (!(await file.stat()).isFile()) return false;
    const tail = Math.max(sought.formats === true ? CREDENTIAL_SPAN : 1, ...sought.keys.map((key) => Buffer.byteLength(key))) - 1;
    const piece = Buffer.alloc(PIECE + tail);
    for (let kept = 0; ;) {
      const { bytesRead } = await file.read(piece, kept, PIECE, null);
      if (bytesRead === 0) return false;
      const seen = piece.subarray(0, kept + bytesRead);
      if (found(seen, sought)) return true;
      kept = Math.min(tail, seen.length);
      piece.copyWithin(0, seen.length - kept, seen.length);
    }
  } finally {
    await file.close();
  }
};

/** The `paths` under `cwd` whose committed form holds what is `sought`, read one file at a time so thousands are never
 *  open at once. */
const filesHolding = (cwd: string, paths: readonly string[], sought: Sought): Promise<readonly string[]> =>
  paths.reduce<Promise<readonly string[]>>(async (before, p) => {
    const held = await before;
    return (await fileHolds(join(cwd, p), sought)) ? [...held, p] : held;
  }, Promise.resolve([]));

/** Whether `path` is gone, so all git can take of it is its removal. A path that cannot be looked at counts as there. */
const gone = async (path: string): Promise<boolean> => {
  const seen = await tryCatch(() => lstat(path));
  return !seen.ok && 'code' in seen.error && (seen.error.code === 'ENOENT' || seen.error.code === 'ENOTDIR');
};

/** A file a commit must not take unasked, and why, in words for the person; `held` where it holds a key Briefy holds, so
 *  it stays out whatever the card says. */
export type SecretFile = { readonly path: string; readonly why: string; readonly held?: true };
const WHY = { named: 'named as secrets are', holding: 'holds a value of your environment no worker is given', formatted: 'holds a credential in its vendor’s format', held: 'holds a key Briefy holds' } as const;

/** The `paths` under `cwd` a commit must not take unasked, each once and in this order: named like a secret, still
 *  on disk and not proven public by its bytes (`provenPublic`; read as any other file then) (`held` where it holds one of `held`), holding one of `known` in any of its forms, holding a credential by
 *  its format; and `keyed`, the files not named like a secret that hold one of `held` (which `known` holds too), which
 *  stop the commit so the worker reads the key from the environment instead. */
export const secretFiles = async (cwd: string, paths: readonly string[], values: { readonly known: readonly string[]; readonly held: readonly string[] }): Promise<{ readonly secret: readonly SecretFile[]; readonly keyed: readonly string[] }> => {
  const there = await Promise.all(paths.map(async (p) => riskOf(p) === 'secret' && !(await gone(join(cwd, p))) && !(await provenPublic(join(cwd, p)))));
  const named = paths.filter((_p, i) => there[i] === true), rest = paths.filter((p) => !named.includes(p));
  // One read of each file for both; only a file that holds either is read again, to say which.
  const known = { keys: values.known.flatMap(formsOf) }, hits = await filesHolding(cwd, rest, { ...known, formats: true });
  const holding = await filesHolding(cwd, hits, known), formatted = hits.filter((p) => !holding.includes(p));
  const heldKeys = { keys: values.held.flatMap(formsOf) }, namedHeld = await filesHolding(cwd, named, heldKeys);
  const namedAs = (path: string): SecretFile => (namedHeld.includes(path) ? { path, why: WHY.held, held: true } : { path, why: WHY.named });
  const secret = [...named.map(namedAs), ...holding.map((path) => ({ path, why: WHY.holding })), ...formatted.map((path) => ({ path, why: WHY.formatted }))];
  return { secret, keyed: await filesHolding(cwd, holding, heldKeys) };
};

/** The `paths` that fit in `budget` bytes by their `sizes`, smallest first, so one large file never leaves the small
 *  ones unread; and the rest, largest first, which are not read and must be said. */
export const withinBudget = (paths: readonly string[], sizes: readonly number[], budget: number): { readonly read: readonly string[]; readonly unread: readonly string[] } => {
  const bySize = paths.map((path, i) => ({ path, size: sizes[i] ?? 0 })).sort((a, b) => a.size - b.size);
  const read = new Set<string>();
  let total = 0;
  for (const f of bySize) {
    total += f.size;
    if (total > budget) break;
    read.add(f.path);
  }
  return { read: paths.filter((p) => read.has(p)), unread: bySize.filter((f) => !read.has(f.path)).reverse().map((f) => f.path) };
};

/** Whether a text holds one of `known` in any of its forms, or, unless `formats` is false, a credential by its format. */
export const holdingSecret = (known: readonly string[], { formats = true }: { readonly formats?: boolean } = {}): ((text: string) => boolean) => {
  const sought = { keys: known.flatMap(formsOf), formats };
  return (text) => found(text, sought);
};
