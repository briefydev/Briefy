// **Briefy updates itself, as agent CLIs do** (the owner, 2026-10-13). The release says what is newest in one
// signed file, `latest.json` beside `install.sh` on briefy.sh: the version, and per platform the binary's url and
// sha256. Read here: the signature checked against the key this binary carries (`core/release-sig.ts`) before a
// word of it is believed; the binary fetched, gzipped where the release has it so (`core/resumed-download.ts`: no clock on the
// whole, and a broken download goes on where it stopped), its sha256 matched, run once in a folder of its own to say its
// version, then put in place by a rename — `versions/<v>/briefy` (`core/versions.ts`) — and the link on the PATH
// moved to it by another. The last three versions are kept, and the one the link names. Only a copy the install
// laid out updates itself: a checkout pulls, and an npm install is told npm's own line, never this one's — which
// would lay a second copy beside npm's (`install.ts installedAs`). What restarts the daemon onto it is the
// caller's (`update-notice.ts`, `briefy update`).
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import { mkdir, rename, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { downloadSigned, partIn, sha256Of, unpacked, type Download } from '../core/resumed-download.js';
import { RELEASE_KEYS, signedBy } from '../core/release-sig.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { newer } from '../core/update-check.js';
import { BINARY, versionIn, type Layout } from '../core/versions.js';
import { snapshotsInUse } from '../workers/keeper-identity.js';

const run = promisify(execFile);

/** Where the release's `latest.json` is; `BRIEFY_RELEASE` names another folder or a `file://` one (the tests'). */
const RELEASE_BASE = 'https://briefy.sh/';
const KEEP = 3;
const LIST_MS = 10_000;
const SAYS_MS = 30_000;
/** A download's folder this old is one a process left behind, not one still filling. */
const LEFT_MS = 86_400_000;
/** A version is a folder name: numbers by dot, and a tag after a dash. Signed or not, nothing else names a path. */
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/u;

const latestJson = z.object({ version: z.string().regex(VERSION), files: z.record(z.string(), z.object({ url: z.string(), sha256: z.string(), gz: z.string().optional(), gzSha256: z.string().optional(), backup: z.string().optional() })) });
export type Latest = z.infer<typeof latestJson>;

/** The release folder, ending in a slash so a name resolves inside it. */
export const releaseBase = (env: NodeJS.ProcessEnv = process.env): string => {
  const base = env['BRIEFY_RELEASE'] ?? RELEASE_BASE;
  return base.endsWith('/') ? base : `${base}/`;
};

/** This machine as the release names it: `darwin-arm64`, `linux-x64`. */
export const platformName = (): string => `${process.platform}-${process.arch}`;

/** A file's bytes, or null on any miss — no network, a 404, a slow answer. */
const bytesOf = async (url: string, ms: number): Promise<Buffer | null> => {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms) }).catch(() => null);
  if (r?.ok !== true) return null;
  const body = await r.arrayBuffer().catch(() => null);
  return body === null ? null : Buffer.from(body);
};

/** `latest.json`, believed only when a key this binary carries signed it: the release key, or its backup (`key`
 *  names the keys of another release: the tests'). */
export const latestRelease = async (o: { readonly base: string; readonly key?: string | readonly string[] }): Promise<Result<Latest, string>> => {
  const url = new URL('latest.json', o.base).href;
  const [body, sig] = await Promise.all([bytesOf(url, LIST_MS), bytesOf(`${url}.sig`, LIST_MS)]);
  if (body === null || sig === null) return err(`no answer from ${url}`);
  if (!signedBy(body, sig.toString('utf8'), o.key ?? RELEASE_KEYS)) return err(`${url} is not signed by Briefy's release key: nothing installed`);
  const read = attempt(() => latestJson.parse(JSON.parse(body.toString('utf8'))));
  return read.ok ? ok(read.value) : err(`${url} is signed but says nothing readable: nothing installed`);
};

/** The versions on disk, newest first. */
const versionsOn = (l: Layout): readonly string[] =>
  existsSync(l.versions) ? readdirSync(l.versions).filter((v) => VERSION.test(v) && existsSync(join(l.versions, v, BINARY))).sort((a, b) => (newer(a, b) ? -1 : newer(b, a) ? 1 : 0)) : [];

/** The version the link names now, or null where it names none of the layout's. */
export const linked = (l: Layout): string | null => versionIn(l, l.link);

/** The link moved to `version` in one step: a new link beside it, renamed over it. A file that is not one of the
 *  layout's links is never replaced. */
const pointLink = async (l: Layout, version: string): Promise<Result<void, string>> => {
  const there = attempt(() => readlinkSync(l.link));
  if (existsSync(l.link) && !there.ok) return err(`${l.link} is a file, not the install's link: run the install line once to lay it out`);
  const beside = `${l.link}.${String(process.pid)}.next`;
  const moved = await tryCatch(async () => {
    await mkdir(join(l.link, '..'), { recursive: true });
    await rm(beside, { force: true });
    await symlink(join(l.versions, version, BINARY), beside);
    await rename(beside, l.link);
  });
  return moved.ok ? ok(undefined) : err(`the link at ${l.link} could not move: ${moved.error.message}`);
};

/** Versions past the newest `KEEP` go, never the one linked, nor the one running, nor one a room holder runs from (scale
 *  step 3: a holder outlives the daemon that started it); a folder a download left goes too. A holder that does not say
 *  what it runs from stops the prune. */
const prune = async (l: Layout, running: string | null): Promise<void> => {
  const held = await snapshotsInUse();
  if (!held.ok) return;
  const kept = new Set([...versionsOn(l).slice(0, KEEP), linked(l), running, ...held.value.map((file) => versionIn(l, file))]);
  for (const name of existsSync(l.versions) ? readdirSync(l.versions) : []) {
    const leftover = name.startsWith('.') && name.endsWith('.partial') && Date.now() - statSync(join(l.versions, name)).mtimeMs > LEFT_MS;
    if (leftover || (VERSION.test(name) && !kept.has(name))) await rm(join(l.versions, name), { recursive: true, force: true });
  }
};

/** Whether `versions/<v>` already holds the binary the release signed. A copy that is there but is not that one —
 *  a fetch a crash cut short, a file changed since — is never linked on its name alone: the signed one is fetched,
 *  the other moved aside under a `.partial` name for `prune` to sweep (the install script does the same). */
const signedCopy = async (home: string, sha256: string): Promise<boolean> => (await sha256Of(join(home, BINARY))) === sha256;

type Asset = { readonly urls: readonly string[]; readonly sha256: string; readonly gzipped: boolean };
/** What is fetched of a platform's files, and from where: the gzipped copy where the release has one. */
const assetOf = (file: Latest['files'][string]): Asset =>
  file.gz === undefined || file.gzSha256 === undefined ? { urls: [file.url, ...(file.backup === undefined ? [] : [file.backup])], sha256: file.sha256, gzipped: false } : { urls: [file.gz, ...(file.backup === undefined ? [] : [`${file.backup}.gz`])], sha256: file.gzSha256, gzipped: true };

type Getting = { readonly layout: Layout; readonly latest: Latest; readonly base: string } & Pick<Download, 'percent'>;

/** The binary for this machine fetched into `versions/<v>`, its sha256 the signed one, and it says its version. */
const fetched = async (o: Getting): Promise<Result<void, string>> => {
  const { layout: l, latest } = o, file = latest.files[platformName()];
  if (file === undefined) return err(`release ${latest.version} has no binary for ${platformName()}`);
  const home = join(l.versions, latest.version);
  if (await signedCopy(home, file.sha256)) return ok(undefined);
  const asset = assetOf(file), part = await partIn(l.versions, latest.version);
  const got = await downloadSigned({ ...o, urls: asset.urls.map((url) => new URL(url, o.base).href), file: part, sha256: asset.sha256 });
  if (!got.ok) return err(`the ${latest.version} binary ${got.error}`);
  const staging = join(l.versions, `.${latest.version}.${String(process.pid)}.partial`);
  const placed = await tryCatch(async () => {
    await mkdir(staging, { recursive: true });
    await unpacked(part, join(staging, BINARY), asset);
    if (!(await signedCopy(staging, file.sha256))) throw new Error('its sha256 is not the signed one');
    const says = (await run(join(staging, BINARY), ['--version'], { timeout: SAYS_MS })).stdout.trim();
    if (says !== latest.version) throw new Error(`it says ${says || 'nothing'} to --version, not ${latest.version}`);
    // Another updater may have put the signed copy there meanwhile: that one stays, and this one is dropped below.
    if (await signedCopy(home, file.sha256)) return;
    if (existsSync(home)) await rename(home, join(l.versions, `.${latest.version}.${String(process.pid)}.unsigned.partial`));
    await rename(staging, home);
  });
  for (const left of [staging, part]) await rm(left, { recursive: true, force: true });
  return placed.ok || (await signedCopy(home, file.sha256)) ? ok(undefined) : err(`the ${latest.version} binary did not install: ${placed.error.message}`);
};

export type Updated = { readonly from: string; readonly to: string } | { readonly current: string };

/** This install brought to the release's newest: fetched, checked, linked, the old pruned — or already there. */
export const updateTo = async (o: Getting & { readonly current: string }): Promise<Result<Updated, string>> => {
  if (!newer(o.latest.version, o.current)) return ok({ current: o.current });
  const got = await fetched(o);
  if (!got.ok) return got;
  const moved = await pointLink(o.layout, o.latest.version);
  if (!moved.ok) return moved;
  await prune(o.layout, o.current).catch(() => undefined);
  return ok({ from: o.current, to: o.latest.version });
};
