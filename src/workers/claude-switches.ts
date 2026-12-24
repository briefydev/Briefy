// **What the CLI's settings switch on**, in any place it reads them from: the user's, a project's, and those of an
// organization, which outrank both. A file that is there and cannot be read or understood may switch anything on.
import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { attempt, tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { FOLDER_SETTINGS, ownFolder, SETTINGS } from './own-config.js';

/** Settings that name settings of an organization for one system, or have a program of its own make them. */
export const MAKERS = ['policyHelper', 'policyHelpers'];

const MAC = process.platform === 'darwin';
/** The CLI's own copy, in the user's config folder, of the settings an organization serves to it. */
const SERVED = 'remote-settings.json';
/** A configuration profile's settings on a Mac, for the user and for the machine. */
const PROFILE = 'com.anthropic.claudecode.plist', PREFERENCES = '/Library/Managed Preferences';
const PLUTIL = '/usr/bin/plutil', PLUTIL_MS = 5000;

/** Where an organization's settings lie on a machine. */
export type Machine = {
  /** Holds a file of them, and a folder of more that is merged with it. */
  readonly managed: string;
  /** The folders a configuration profile's are in; none where the machine has no profiles. */
  readonly profiles: () => readonly string[];
  readonly profileJson: (path: string) => Promise<string>;
};
const THIS_MACHINE: Machine = {
  managed: MAC ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code',
  profiles: () => {
    if (!MAC) return [];
    const user = attempt(() => userInfo().username);
    return [PREFERENCES, ...(user.ok ? [join(PREFERENCES, user.value)] : [])];
  },
  profileJson: async (path) => (await promisify(execFile)(PLUTIL, ['-convert', 'json', '-o', '-', '--', path], { timeout: PLUTIL_MS })).stdout,
};

/** `unread`: there are settings, and what they say is not known. */
type Found = 'on' | 'unread' | null;
export type Reads = (settings: Readonly<Record<string, unknown>>) => Found;
const firstOf = (found: readonly Found[]): Found => found.find((one) => one === 'on') ?? found.find((one) => one !== null) ?? null;

const NOT_THERE: ReadonlySet<unknown> = new Set(['ENOENT', 'ENOTDIR']);
const missingOr = (error: Error): Found => ('code' in error && NOT_THERE.has(error.code) ? null : 'unread');
const inText = (reads: Reads, text: string): Found => {
  if (text.trim() === '') return null;
  const read = attempt((): unknown => JSON.parse(text));
  return read.ok && isObject(read.value) ? reads(read.value) : 'unread';
};
const inFile = async (reads: Reads, path: string): Promise<Found> => {
  const text = await tryCatch(() => readFile(path, 'utf8'));
  return text.ok ? inText(reads, text.value) : missingOr(text.error);
};
const inDropIns = async (reads: Reads, folder: string): Promise<Found> => {
  const names = await tryCatch(() => readdir(folder));
  if (!names.ok) return missingOr(names.error);
  return firstOf(await Promise.all(names.value.filter((name) => name.endsWith('.json')).map((name) => inFile(reads, join(folder, name)))));
};
const inProfile = async (reads: Reads, path: string, { profileJson }: Machine): Promise<Found> => {
  const there = await tryCatch(() => readFile(path));
  if (!there.ok) return missingOr(there.error);
  const json = await tryCatch(() => profileJson(path));
  return json.ok ? inText(reads, json.value) : 'unread';
};
/** What the user's settings, an organization's and those in `files` say. */
export const foundIn = async (reads: Reads, { files = [], machine = THIS_MACHINE }: { readonly files?: readonly string[]; readonly machine?: Machine | undefined }): Promise<Found> => firstOf(await Promise.all([
  ...[join(ownFolder(), SETTINGS), ...files, join(ownFolder(), SERVED), join(machine.managed, 'managed-settings.json')].map((file) => inFile(reads, file)),
  inDropIns(reads, join(machine.managed, 'managed-settings.d')),
  ...machine.profiles().map((folder) => inProfile(reads, join(folder, PROFILE), machine)),
]));

const sandbox: Reads = (settings) => {
  if (isObject(settings['sandbox']) && Boolean(settings['sandbox']['enabled'])) return 'on';
  return MAKERS.some((name) => name in settings) ? 'unread' : null;
};
const BOXED: Readonly<Record<NonNullable<Found>, string>> = { on: 'on by the setting sandbox.enabled', unread: 'whose settings could not be read' };
/** How the CLI's own sandbox may be on, as a row says it (`worker-git.ts pastSandbox`), or undefined where it is off.
 *  `projects`: the folders whose settings that CLI reads too. */
export const ownSandbox = async (projects: readonly string[] = [], machine?: Machine): Promise<string | undefined> => {
  const found = await foundIn(sandbox, { files: projects.flatMap((folder) => FOLDER_SETTINGS.map((name) => join(folder, name))), machine });
  return found === null ? undefined : BOXED[found];
};
