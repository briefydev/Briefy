import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Image } from './types.js';

/** A turn's input: the text, and — with pictures (T6) — the pictures as files beside it, since the thread takes a
 *  picture by path and nothing else; `done` takes the files away when the turn is over. `named`: the items a line goes with (`codex-skills.ts`). */
export const inputOf = async (said: string, images: readonly Image[], named: readonly unknown[] = []): Promise<{ readonly items: readonly unknown[]; readonly done: () => Promise<void> }> => {
  const words = { type: 'text', text: said, text_elements: [] };
  if (images.length === 0) return { items: [...named, words], done: () => Promise.resolve() };
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'briefy-look-')));
  try {
  const paths = await Promise.all(images.map(async (i, n) => {
    const path = join(dir, `${String(n)}.${i.mediaType.replace('image/', '')}`);
    await writeFile(path, Buffer.from(i.data, 'base64'), { flag: 'wx', mode: 0o600 });
    const canonical = await realpath(path);
    if (!canonical.startsWith(`${dir}/`)) throw new Error('Briefy’s attachment escaped its private temporary folder. Attach the image again.');
    return canonical;
  }));
  return { items: [...paths.map((path) => ({ type: 'localImage', path })), ...named, words], done: () => rm(dir, { recursive: true, force: true }) };
  } catch (cause) { await rm(dir, { recursive: true, force: true }); throw cause; }
};
