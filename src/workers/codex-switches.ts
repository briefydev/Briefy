// **What a Codex config makes of Codex's own sandbox**, in any place Codex reads one from: the user's, a project's, and an
// administrator's. A file that is there and cannot be read or understood may set anything.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { attempt, tryCatch, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { SYSTEM } from '../providers/codex-imposed.js';
import { codexHome } from '../providers/login-homes.js';
import { absent } from '../providers/native-files.js';
import { wholeWritten } from './jail-written.js';

type Table = Readonly<Record<string, unknown>>;
const CONFIG = 'config.toml';
/** An administrator's, each read by every Codex on this computer. */
const ADMINISTERED = ['requirements.toml', CONFIG, 'managed_config.toml'];

/** A config as it stands: empty where there is no file, and null where it cannot be read. */
const standing = (text: Result<string, Error>): Table | null => {
  if (!text.ok) return absent(text.error) ? {} : null;
  const read = attempt((): unknown => parseToml(text.value));
  return read.ok && isObject(read.value) ? read.value : null;
};
const configIn = async (file: string): Promise<Table | null> => standing(await tryCatch(() => readFile(file, 'utf8')));
/** A project's, which a worker can write. */
const projectConfigIn = async (file: string): Promise<Table | null> => standing(await tryCatch(async () => (await wholeWritten(file)).toString('utf8')));

/** Whether a config makes a permission profile, or starts Codex in one: what it opens to reading is not known, and Briefy's
 *  hooks folder may not be. The built-in ones, named with a colon, read the whole disk. */
const profiled = ({ permissions, default_permissions: named }: Table): boolean =>
  permissions !== undefined || (typeof named === 'string' && !named.startsWith(':'));

/** How Codex's own sandbox may keep git from that folder, as a row says it (`worker-git.ts pastSandbox`), or undefined.
 *  `folders`: the project's `.codex` folders that count for this Codex; `home`: its own, the user's where none is given. */
export const codexSandbox = async (folders: readonly string[], { home = codexHome(), system = SYSTEM }: { readonly home?: string; readonly system?: string } = {}): Promise<string | undefined> => {
  const configs = await Promise.all([
    ...[join(home, CONFIG), ...ADMINISTERED.map((name) => join(system, name))].map(async (file) => ({ file, config: await configIn(file) })),
    ...folders.map((folder) => join(folder, CONFIG)).map(async (file) => ({ file, config: await projectConfigIn(file) })),
  ]);
  const set = configs.find(({ config }) => config !== null && profiled(config));
  if (set !== undefined) return `with a permission profile set in ${set.file}`;
  const unread = configs.find(({ config }) => config === null);
  return unread === undefined ? undefined : `whose settings in ${unread.file} could not be read`;
};
