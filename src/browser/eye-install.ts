// What the local eye is made of, and how it gets onto this machine (T6 row 5, D18). Nobody carries a model
// they did not ask for: Briefy ships none, installs none on its own, and reaches nothing already on the PATH —
// no Ollama, no LM Studio, no system llama.cpp. A person who wants no cloud says `/eye on`, reads one card
// that names the bytes, and Briefy fetches exactly these three files into its own home:
//
//   $BRIEFY_HOME/eye/llama/   the release build of llama.cpp for this platform (its server and its libraries)
//   $BRIEFY_HOME/eye/model.gguf · mmproj.gguf   Holo-3.1-0.8B at Q8 and its vision projector
//
// Every file is checked against the checksum its own source published before it is kept — the release's digest
// from GitHub's API, the model's from the Hugging Face repo — so a mirror, a proxy or a bad download is
// refused rather than run. `/eye off` deletes the directory and the machine is as it was.
//
// The build is pinned (llama.cpp b11052): the one measured on 2026-09-19 at 1.22 s a look, 20/20 right
// (`notes/research-eyes-2026-09.md`). A newer one is not pulled in by itself — a model that answers differently
// than it was measured to is not an upgrade, it is a surprise.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { download } from '../core/download.js';
import { paths } from '../core/paths.js';
import { err, ok, type Result } from '../core/result.js';

const run = promisify(execFile);

/** One file Briefy fetches: where it comes from, what it must hash to, and how big it is — so the card can
 *  say the bytes before anything is downloaded. */
type Asset = { readonly url: string; readonly sha256: string; readonly bytes: number };

const RELEASE = 'b11052';
const releaseUrl = (file: string): string => `https://github.com/ggml-org/llama.cpp/releases/download/${RELEASE}/${file}`;

/** The llama.cpp release build per platform, by the digests GitHub publishes for that release's assets.
 *  Linux and WSL2 take the same Ubuntu build the spec names; a platform not here has no local eye. */
const SERVERS: Readonly<Record<string, Asset>> = {
  'darwin-arm64': { url: releaseUrl(`llama-${RELEASE}-bin-macos-arm64.tar.gz`), sha256: '6edf107c7e2513b0365b0446e0dc7ee458c91d8462621c818b2b8fba9c7665a9', bytes: 11_173_593 },
  'darwin-x64': { url: releaseUrl(`llama-${RELEASE}-bin-macos-x64.tar.gz`), sha256: '901c7fd930b5354e444b6f608bcde69d2e79427c66eb15d21794302a9fa56933', bytes: 11_206_813 },
  'linux-arm64': { url: releaseUrl(`llama-${RELEASE}-bin-ubuntu-arm64.tar.gz`), sha256: '1a556dd977873ce1bcf3c9822304825014d4f032e53410547d843bc3637319b0', bytes: 13_485_241 },
  'linux-x64': { url: releaseUrl(`llama-${RELEASE}-bin-ubuntu-x64.tar.gz`), sha256: '4393f4e075757857d1f361420487d9d602516c64f7cd8c0035e1758e0c72355a', bytes: 16_866_942 },
};

const HF = 'https://huggingface.co/mradermacher/Holo-3.1-0.8B-GGUF/resolve/main';
/** The weights and the vision projector, by the checksums the model repo publishes for them. */
const MODEL: Asset = { url: `${HF}/Holo-3.1-0.8B.Q8_0.gguf`, sha256: '54b3f4e1c14338e30e2f1e5519013f1f482d414a1df20d53db665720a8494b5b', bytes: 1_082_016_800 };
const MMPROJ: Asset = { url: `${HF}/Holo-3.1-0.8B.mmproj-Q8_0.gguf`, sha256: 'edef9f77b4432a046c6585dcaec76c8ac48f56f0d975e5e4f02bb9b38090c62e', bytes: 115_924_352 };

export const MODEL_NAME = 'Holo-3.1-0.8B';

export const eyeDir = (): string => join(paths.home, 'eye');
export const modelPath = (): string => join(eyeDir(), 'model.gguf');
export const mmprojPath = (): string => join(eyeDir(), 'mmproj.gguf');
/** The server inside the release build: the archive keeps its binaries under `build/bin`. */
export const serverPath = (): string => join(eyeDir(), 'llama', 'build', 'bin', 'llama-server');

const serverFor = (): Asset | null => SERVERS[`${platform()}-${arch()}`] ?? null;

/** Whether this machine has a build at all: asked before the card, because a card that names 0 MB and then
 *  says "there is none for you" is a question nobody should have been asked. */
export const eyeAvailable = (): string => (serverFor() === null ? `there is no local eye for ${platform()}-${arch()} — llama.cpp ${RELEASE} builds for macOS and Linux (and WSL2), and the look goes to the model answering you` : '');

/** Whether the eye is on this machine: all three files, where `/eye on` put them. */
export const eyeInstalled = (): boolean => existsSync(serverPath()) && existsSync(modelPath()) && existsSync(mmprojPath());

/** How much of a checksum a person needs to see to know two are not the same one. */
const SUM_CHARS = 12;
const GB = 1_000_000_000;
const MB = 1_000_000;
const ONE = 1;
const bytesSaid = (n: number): string => (n >= GB ? `${(n / GB).toFixed(ONE)} GB` : `${String(Math.round(n / MB))} MB`);

/** The one card's words (D18): what is fetched, from where, and how much of the disk it takes. Said before a
 *  single byte moves, and never asked again once the answer is yes. */
export const eyeCard = (): string => {
  const server = serverFor();
  const total = (server?.bytes ?? 0) + MODEL.bytes + MMPROJ.bytes;
  return [
    `download a local eye — ${bytesSaid(total)} into ${eyeDir()}?`,
    `· ${MODEL_NAME} at Q8 with its projector (${bytesSaid(MODEL.bytes + MMPROJ.bytes)}), from huggingface.co`,
    `· llama.cpp ${RELEASE} for ${platform()}-${arch()} (${bytesSaid(server?.bytes ?? 0)}), from github.com`,
    'it runs only while a goal is looking at something, and nothing leaves this machine. /eye off removes it.',
  ].join('\n');
};

const fetchBytes = (url: string): Promise<Result<Buffer, string>> => download('eye', url);

export type Fetcher = (url: string) => Promise<Result<Buffer, string>>;

/** One asset fetched and checked. A file whose bytes do not hash to what its source published is not written:
 *  the whole point of fetching a model yourself is knowing which model you got. */
const got = async (asset: Asset, fetcher: Fetcher): Promise<Result<Buffer, string>> => {
  const bytes = await fetcher(asset.url);
  if (!bytes.ok) return bytes;
  const sum = createHash('sha256').update(bytes.value).digest('hex');
  return sum === asset.sha256 ? bytes : err(`eye: ${asset.url} did not match its published checksum — ${sum.slice(0, SUM_CHARS)} for ${asset.sha256.slice(0, SUM_CHARS)}; nothing was kept`);
};

/** The release archive unpacked with the platform's own `tar`, which both macOS and Linux have. */
const unpack = async (archive: string, into: string): Promise<Result<void, string>> => {
  mkdirSync(into, { recursive: true });
  try {
    await run('tar', ['-xzf', archive, '-C', into]);
    return ok(undefined);
  } catch (e: unknown) {
    return err(`eye: the release could not be unpacked — ${e instanceof Error ? e.message : String(e)}`);
  }
};

/** The three files onto this machine, the card already answered. A file that is already there and checked is
 *  not fetched again, so a download that dies on the last gigabyte does not start from nothing; the archive is
 *  cleaned either way, and until all three are there the eye reports itself off. */
export const installEye = async (fetcher: Fetcher = fetchBytes): Promise<Result<string, string>> => {
  const server = serverFor();
  if (server === null) return err(`eye: no llama.cpp build for ${platform()}-${arch()} in release ${RELEASE} — the local eye is macOS and Linux (and WSL2) for now`);
  mkdirSync(eyeDir(), { recursive: true });
  const archive = join(eyeDir(), 'llama.tar.gz');
  for (const [asset, into] of [[server, archive], [MODEL, modelPath()], [MMPROJ, mmprojPath()]] as const) {
    if (into !== archive && existsSync(into)) continue;
    const bytes = await got(asset, fetcher);
    if (!bytes.ok) {
      rmSync(archive, { force: true });
      return bytes;
    }
    writeFileSync(into, bytes.value);
  }
  const unpacked = await unpack(archive, join(eyeDir(), 'llama'));
  if (!unpacked.ok) return unpacked;
  rmSync(archive, { force: true });
  return eyeInstalled() ? ok(`the local eye is on · ${MODEL_NAME} · ${eyeDir()}`) : err(`eye: ${serverPath()} is not in the release archive`);
};

/** `/eye off`: the directory and everything under it. The machine is as it was before the card was answered. */
export const removeEye = (): string => {
  if (!existsSync(eyeDir())) return 'the local eye is off — nothing to remove';
  rmSync(eyeDir(), { recursive: true, force: true });
  return 'the local eye is off · its files are gone';
};
