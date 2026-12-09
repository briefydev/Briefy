// The native-login transport is proven against exact bytes, independently of the user's upgradable CLI.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { onPath, shippedCodex } from './cli-bins.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { privateNativeFolder } from './login-homes.js';
import { stampOf } from './file-stamp.js';

const VERSION = '0.163.0';
const DIGEST = '8813367285524ac798dd96d1b071aea30d58708c7226fd236cd275cf1cfdee31';
export const NATIVE_RUNTIME_IDENTITY = { version: VERSION, sha256: DIGEST };
const OTHER_WRITE = 0o022;
const OWNER_EXECUTE = 0o500;
type Runtime = { readonly bin: string; readonly generation: string };

const regularRuntime = async (file: string): Promise<void> => {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & OTHER_WRITE) !== 0 || (stat.mode & OWNER_EXECUTE) !== OWNER_EXECUTE) throw new Error('The pinned Codex runtime is not a private regular executable.');
};

/** Streaming bounds memory. Check identity again afterwards: a changing file never earns a lease. */
export const verifyRuntime = async (file: string, expected: string): Promise<Result<string, string>> => {
  const read = await tryCatch(async () => {
    const before = stampOf(file);
    if (before === null) throw new Error('The pinned Codex runtime is missing; restore Codex 0.163.0 and retry.');
    await regularRuntime(file);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) {
      const data: unknown = chunk;
      if (!Buffer.isBuffer(data)) throw new Error('The pinned runtime could not be read as bytes.');
      hash.update(data);
    }
    const after = stampOf(file);
    if (hash.digest('hex') !== expected || after?.stamp !== before.stamp || after.at !== before.at) throw new Error('The pinned Codex runtime changed. Restore Codex 0.163.0 before retrying; Briefy has not switched logins.');
    return file;
  });
  return read.ok ? ok(read.value) : err(read.error.message);
};

export const nativeRuntime = async (home: string = homedir()): Promise<Result<Runtime, string>> => {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return err('Briefy’s native Codex login is not proven on this platform yet. Keep the current login choice.');
  const dir = join(home, '.local', 'share', 'briefy-native-runtime');
  const bin = join(dir, `codex-${VERSION}-${DIGEST}`);
  const prepared = await tryCatch(async () => {
    const folder = privateNativeFolder(dir);
    if (!folder.ok) throw new Error(folder.error);
    const found = await lstat(bin).catch(() => null);
    if (found !== null) return;
    const entry = onPath('codex');
    const source = entry === null ? shippedCodex() : shippedCodex(await realpath(entry));
    if (source === null) throw new Error('Install @openai/codex@0.163.0, then retry Briefy’s native login.');
    const checked = await verifyRuntime(source, DIGEST);
    if (!checked.ok) throw new Error(checked.error);
    try {
      await copyFile(source, bin, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      await chmod(bin, OWNER_EXECUTE);
    } catch (cause) {
      if (!(cause instanceof Error) || !('code' in cause) || cause.code !== 'EEXIST') throw cause;
    }
  });
  if (!prepared.ok) return err(prepared.error.message);
  const verified = await verifyRuntime(bin, DIGEST);
  return verified.ok ? ok({ bin: verified.value, generation: `${VERSION}:${DIGEST}:native-v1` }) : verified;
};
