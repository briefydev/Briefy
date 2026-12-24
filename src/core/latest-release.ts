// **What the newest release is**: the signed `latest.json` beside `install.sh` on briefy.sh, its signature checked against
// the keys this binary carries (`release-sig.ts`) before a word of it is believed. The site hands out a copy of it up to
// ten minutes old whatever it is asked, so an update a person asks for reads it where it is published from, the
// repository the site is made of: the same signed file, an older release made the newest again included.
import { z } from 'zod';
import { RELEASE_KEYS, signedBy } from './release-sig.js';
import { attempt, err, ok, type Result } from './result.js';

/** Where the release's `latest.json` is; `BRIEFY_RELEASE` names another folder or a `file://` one (the tests'). */
const RELEASE_BASE = 'https://briefy.sh/';
/** The folder the site is published from. Another release's folder is read alone. */
const RELEASE_SOURCE = 'https://api.github.com/repos/briefydev/briefydev.github.io/contents/';
/** A file itself from there, not a description of it. */
const AS_FILE = { accept: 'application/vnd.github.raw+json' };
const LIST_MS = 10_000;
/** A version is a folder name: numbers by dot, and a tag after a dash. Signed or not, nothing else names a path. */
export const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/u;

const latestJson = z.object({ version: z.string().regex(VERSION), files: z.record(z.string(), z.object({ url: z.string(), sha256: z.string(), gz: z.string().optional(), gzSha256: z.string().optional(), backup: z.string().optional() })) });
export type Latest = z.infer<typeof latestJson>;

/** The release folder, ending in a slash so a name resolves inside it. */
export const releaseBase = (env: NodeJS.ProcessEnv = process.env): string => {
  const base = env['BRIEFY_RELEASE'] ?? RELEASE_BASE;
  return base.endsWith('/') ? base : `${base}/`;
};

type Got = { readonly body: Buffer; readonly changed: string };
/** A file's bytes and when it last changed, '' where that is not said; null on any miss — no network, a 404, a slow answer. */
const fileOf = async (url: string): Promise<Got | null> => {
  const r = await fetch(url, { headers: AS_FILE, signal: AbortSignal.timeout(LIST_MS) }).catch(() => null);
  if (r?.ok !== true) return null;
  const body = await r.arrayBuffer().catch(() => null);
  return body === null ? null : { body: Buffer.from(body), changed: r.headers.get('last-modified') ?? '' };
};

type Read = { readonly latest: Latest; readonly changed: string };
const readIn = async (folder: string, key: string | readonly string[]): Promise<Result<Read, string>> => {
  const url = new URL('latest.json', folder).href;
  const [file, sig] = await Promise.all([fileOf(url), fileOf(`${url}.sig`)]);
  if (file === null || sig === null) return err(`no answer from ${url}`);
  if (!signedBy(file.body, sig.body.toString('utf8'), key)) return err(`${url} is not signed by Briefy's release key: nothing installed`);
  const read = attempt(() => latestJson.parse(JSON.parse(file.body.toString('utf8'))));
  return read.ok ? ok({ latest: read.value, changed: file.changed }) : err(`${url} is signed but says nothing readable: nothing installed`);
};

type From = { readonly base: string; /** The keys of another release: the tests'. */ readonly key?: string | readonly string[] };

/** `latest.json` as the release folder hands it out: for a look nobody waits on, which the next one corrects. */
export const latestRelease = async (o: From): Promise<Result<Latest, string>> => {
  const read = await readIn(o.base, o.key ?? RELEASE_KEYS);
  return read.ok ? ok(read.value.latest) : read;
};

const doubtOf = (base: string, { latest, changed }: Read): string =>
  `${new URL(base).host} names ${latest.version}${changed === '' ? '' : `, from ${changed}`}, and its answer can be ten minutes old; GitHub, where it is published, could not be read, so a newer release may be out`;

/** `doubt`: why a newer release may be out than this one, '' where none is. */
export type Newest = Latest & { readonly doubt: string };
/** **The newest release, for a person who asked**: read where it is published from. Where that does not answer, what the
 *  site hands out, with what it is and from when. */
export const newestRelease = async (o: From & { readonly source?: string }): Promise<Result<Newest, string>> => {
  const key = o.key ?? RELEASE_KEYS, source = o.source ?? (o.base === RELEASE_BASE ? RELEASE_SOURCE : null);
  const published = source === null ? null : await readIn(source, key);
  if (published?.ok === true) return ok({ ...published.value.latest, doubt: '' });
  const served = await readIn(o.base, key);
  if (!served.ok) return served;
  return ok({ ...served.value.latest, doubt: published === null ? '' : doubtOf(o.base, served.value) });
};
