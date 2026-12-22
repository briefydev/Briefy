// Test fixture for a folder a jail writes (`jail-written.ts`): a worker's folders where the daemon checks every one down
// to them, another folder stood in their place, and what the daemon's log said of it.
import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';
import { paths } from '../core/paths.js';
import { FACTS_DIR } from './browser-asks.js';
import { tempDir, until } from './fixture.js';

const SAID_MS = 5000;
const ID_BYTES = 4;

/** A worker's home under the vendor root, and its facts folder: not made. */
export const workerFolders = (label: string): { readonly home: string; readonly dir: string } => {
  const home = join(paths.home, 'vendor', `${label}-${randomBytes(ID_BYTES).toString('hex')}`);
  return { home, dir: join(home, FACTS_DIR) };
};

/** Whether the daemon's log says `text` once `act` has run; its lines are kept off the test's own output. */
export const saidInLog = async (text: string, act: () => void): Promise<boolean> => {
  const said = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  try {
    act();
    return await until(() => said.mock.calls.some(([line]) => String(line).includes(text)), SAID_MS);
  } finally {
    said.mockRestore();
  }
};

/** Another folder, holding the file `planted`, stood where a worker's facts folder — or its home — was, until the
 *  daemon's log says the folder is left alone; then the worker's own is back. `left`: whether the log said so. */
export const stoodInPlace = async (linked: 'facts' | 'home', at: { readonly home: string; readonly dir: string }, planted: { readonly name: string; readonly text: string }): Promise<{ readonly left: boolean; readonly other: string }> => {
  const away = await tempDir(), other = join(away, FACTS_DIR);
  mkdirSync(other);
  writeFileSync(join(other, planted.name), planted.text);
  const [place, target] = linked === 'facts' ? [at.dir, other] : [at.home, away];
  const left = await saidInLog(`${at.dir} (a folder a jail writes) is left alone`, () => {
    renameSync(place, `${place}.aside`);
    symlinkSync(target, place);
  });
  rmSync(place);
  renameSync(`${place}.aside`, place);
  return { left, other };
};
