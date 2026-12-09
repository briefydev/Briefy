// Replace this client through the program's existing launcher. The daemon and its workers are untouched.
import { lstatSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir, userInfo } from 'node:os';
import { attempt } from './core/result.js';
import { parsed } from './core/json.js';
import { self } from './core/runtime.js';
import { reloadState, type ReloadState } from './engine/reload.js';

const HANDOFF = 'BRIEFY_CLIENT_RELOAD';
const OTHER_BITS = 0o077;
const clear = (file: string): void => { unlinkSync(file); rmdirSync(join(file, '..')); };

const privatePath = (file: string): void => {
  const parent = dirname(file);
  if (basename(file) !== 'state.json' || !basename(parent).startsWith('briefy-client-reload-') || dirname(resolve(parent)) !== resolve(tmpdir())) throw new Error('invalid client reload path — reopen Briefy');
  const owner = lstatSync(parent);
  if (!owner.isDirectory() || owner.uid !== userInfo().uid || (owner.mode & OTHER_BITS) !== 0) throw new Error('client reload folder is not private — reopen Briefy');
};

/** Only this user's private regular file is accepted. Consume it once; its path never reaches workers. */
export const readClientReload = (): ReloadState | undefined => {
  const file = process.env['BRIEFY_CLIENT_RELOAD'];
  delete process.env['BRIEFY_CLIENT_RELOAD'];
  if (file === undefined) return undefined;
  privatePath(file);
  const st = lstatSync(file);
  if (!st.isFile() || st.uid !== userInfo().uid || (st.mode & OTHER_BITS) !== 0 || st.nlink !== 1) throw new Error('client reload data is not private — reopen Briefy');
  const kept = reloadState.parse(parsed(readFileSync(file, 'utf8')));
  clear(file);
  return kept;
};

/** execve was verified on the installed Bun. Its argv includes argv[0], unlike spawn's args. */
export const replaceClient = (kept: ReloadState, host?: string): string => {
  let file = '';
  const replaced = attempt(() => {
    const next = self('', host === undefined ? [] : ['--host', host]);
    const dir = mkdtempSync(join(tmpdir(), 'briefy-client-reload-'));
    file = join(dir, 'state.json');
    writeFileSync(file, JSON.stringify(kept), { mode: 0o600, flag: 'wx' });
    if (process.execve === undefined) throw new Error('this runtime cannot replace a client');
    process.execve(next.file, [next.file, ...next.args.filter((arg) => arg !== '')], { ...next.env, [HANDOFF]: file });
  });
  if (file !== '') attempt(() => { clear(file); });
  return replaced.ok ? '' : `Could not reload: ${replaced.error.message}. Press R to retry; your draft is kept.`;
};
