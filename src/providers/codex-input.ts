import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Thread } from './codex-saved.js';
import type { Image, Provider } from './types.js';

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

/** The turn running on a thread, which a line typed while it answers is steered into (`turn/steer`). */
export type Active = { current: { readonly t: Thread; readonly turnId: string } | null };
export const steered = async ({ current: on }: Active, input: readonly unknown[], ref?: string): Promise<boolean> =>
  on !== null && (await on.t.server.call('turn/steer', { threadId: on.t.id, input, expectedTurnId: on.turnId, ...(ref === undefined ? {} : { clientUserMessageId: ref }) })).ok;
/** Ends the running turn at the caller's word, and the turn then says its own end: for a thread sealed around tools of ours. */
export const finishing = (active: Active, { holds }: { readonly holds?: true }): Pick<Provider, 'finish'> => (holds !== true ? {} : {
  finish: async () => {
    const on = active.current;
    if (on !== null) await on.t.server.call('turn/interrupt', { threadId: on.t.id, turnId: on.turnId });
  },
});
