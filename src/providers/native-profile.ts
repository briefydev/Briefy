// **The private Codex home of Briefy's own sign-in, made fit to start.** Briefy's values are put in force where Codex
// starts and on each thread, so the home's settings stay as they are written, any Briefy does not know among them. What
// no such value can hold is moved aside in the same folder, and said once.
import { execFile } from 'node:child_process';
import { lstat, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { log } from '../core/log.js';
import { attempt, err, ok, tryCatch, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { valueAt } from './codex-imposed.js';
import { absent, readNativeFile, writeNativeFile } from './native-files.js';

const run = promisify(execFile);
const LOAD_MS = 15_000;

/** They decide where the sign-in is sent, or end it: a value of Briefy's own in their place would also replace one an
 *  administrator chose. */
const SIGN_IN = ['model_provider', 'openai_base_url', 'chatgpt_base_url', 'forced_login_method', 'forced_chatgpt_workspace_id'];
/** Codex joins these to Briefy's own, so no value takes one away. */
const VARIABLES = ['shell_environment_policy', 'set'];

/** Why Codex may not start on a config, by what Briefy itself reads in it, or null. */
const whyNot = (raw: string): string | null => {
  const parsed = attempt(() => parseToml(raw));
  if (!parsed.ok) return 'it is not valid TOML';
  const key = SIGN_IN.find((name) => valueAt(parsed.value, [name]) !== undefined);
  if (key !== undefined) return `its “${key}” decides where the sign-in is used`;
  return valueAt(parsed.value, VARIABLES) === undefined ? null : `its “${VARIABLES.join('.')}” gives every command variables of its own`;
};

/** Whether Codex itself ended on a home with an error: a run that was stopped, or that did not start, says nothing of it. */
const refuses = async (bin: string, home: string): Promise<boolean> => {
  const ran = await tryCatch(() => run(bin, ['features', 'list'], { cwd: home, env: { HOME: home, CODEX_HOME: home, PATH: '/usr/bin:/bin' }, timeout: LOAD_MS }));
  return !ran.ok && isObject(ran.error) && typeof ran.error['code'] === 'number';
};
/** A home for one load, holding this config alone. */
const refusesAlone = async (bin: string, profile: string, config: string): Promise<boolean> => {
  const home = await mkdtemp(join(profile, 'briefy-inspect-'));
  try {
    await writeNativeFile(join(home, 'config.toml'), config);
    return await refuses(bin, home);
  } finally { await rm(home, { recursive: true, force: true }); }
};
/** Whether the config is what Codex refuses: by itself and in its own home, where an empty one is not. By itself first: a
 *  load of the signed-in home also asks the network for its workspace's settings. */
const atFault = async (bin: string, profile: string, config: string): Promise<boolean> =>
  await refusesAlone(bin, profile, config) && await refuses(bin, profile) && !(await refusesAlone(bin, profile, ''));

/** What was moved and not yet said. */
const unsaid: string[] = [];
/** What Briefy moved aside since this was last asked, a line each. */
export const movedAside = (): readonly string[] => unsaid.splice(0);

const freeName = async (file: string, nth = 1): Promise<string> => {
  const name = `${file}.set-aside${nth === 1 ? '' : `-${String(nth)}`}`;
  const found = await tryCatch(() => lstat(name));
  if (found.ok) return freeName(file, nth + 1);
  if (!absent(found.error)) throw found.error;
  return name;
};
const moveAside = async (file: string, why: string): Promise<Result<void, string>> => {
  const moved = await tryCatch(async () => { const to = await freeName(file); await rename(file, to); return to; });
  if (!moved.ok) return err(`Briefy could not move ${file} aside: ${moved.error.message}`);
  const line = `Briefy moved ${file} of its own Codex sign-in to ${moved.value}, unchanged: ${why}`;
  unsaid.push(line); log(line);
  return ok(undefined);
};

/** The config last read as fit, by its home. */
const fit = new Map<string, string>();
const unloadable = async (bin: string, profile: string, config: string): Promise<boolean> => {
  const key = `${bin}\n${config}`;
  if (fit.get(profile) === key) return false;
  const fault = await atFault(bin, profile, config);
  if (!fault) fit.set(profile, key);
  return fault;
};
const settleConfig = async (profile: string, bin: string | null): Promise<Result<void, string>> => {
  const file = join(profile, 'config.toml');
  const read = await tryCatch(() => readNativeFile(file, { ownerOnly: false }));
  if (!read.ok) return absent(read.error) ? ok(undefined) : err('Briefy cannot read its native Codex profile config.toml. Restore access and retry.');
  if (read.value.trim() === '') return ok(undefined);
  const why = whyNot(read.value) ?? (bin !== null && await unloadable(bin, profile, read.value) ? 'Codex cannot load it' : null);
  return why === null ? ok(undefined) : moveAside(file, why);
};

/** Command rules are Briefy's to apply here, so a folder of them is moved aside. */
const settleRules = async (profile: string): Promise<Result<void, string>> => {
  const folder = join(profile, 'rules'), read = await tryCatch(() => readdir(folder));
  if (!read.ok) return absent(read.error) ? ok(undefined) : err(`Briefy cannot read ${folder}. Restore access and retry.`);
  return read.value.some((name) => name.endsWith('.rules')) ? moveAside(folder, 'its command rules can run a command before Codex asks') : ok(undefined);
};

/** Asked before a Codex loads the home, at each start and each reading of the sign-in. `bin`: the Codex about to start on
 *  it, null where only the sign-in is read. */
export const settleProfile = async (profile: string, bin: string | null): Promise<Result<void, string>> => {
  const config = await settleConfig(profile, bin);
  return config.ok ? settleRules(profile) : config;
};
