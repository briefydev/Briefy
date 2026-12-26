// The pictures Codex makes in your own chat: whether the thread may make them, and what the chat shows of one.
import { z } from 'zod';
import { tryCatch } from '../core/result.js';
import type { AppServer } from './codex-app.js';
import { pictureAt } from './picture.js';

/** The feature of Codex that makes pictures. */
const PICTURES = 'image_generation';

const login = z.object({ account: z.object({ type: z.string() }) });
const ON_A_KEY = 'Codex makes no pictures in this chat: it is signed in with an API key, where each picture is billed. On a ChatGPT plan it makes them.';
/** Whether the login of the thread's process makes pictures, and what the chat is told where it does not. Only a ChatGPT
 *  plan does: a login Codex does not name could be billed for each. */
export const picturesOn = async (server: AppServer): Promise<{ readonly on: boolean; readonly said: readonly string[] }> => {
  const account = await server.call('account/read', { refreshToken: false });
  const type = account.ok ? login.safeParse(account.value).data?.account.type : undefined;
  return { on: type === 'chatgpt', said: type === 'apiKey' ? [ON_A_KEY] : [] };
};
/** A thread's features, with pictures left as your own Codex settings have them where its login makes them. */
export const withPictures = (features: Readonly<Record<string, boolean>>, o: { readonly pictures: boolean }): Readonly<Record<string, boolean>> =>
  o.pictures ? Object.fromEntries(Object.entries(features).filter(([name]) => name !== PICTURES)) : { ...features, [PICTURES]: false };

const made = z.object({ status: z.string(), result: z.string().catch(''), savedPath: z.string().nullish(), failure: z.object({ type: z.string() }).nullish().catch(null) });
type Block = { readonly type: 'text'; readonly text: string } | { readonly type: 'image'; readonly mimeType: string; readonly data: string };
const words = (text: string): Block => ({ type: 'text', text });
/** The file is read first: its own bytes say which kind of picture it is. */
const pictureOf = async (savedPath: string | null, result: string): Promise<Block> => {
  const file = savedPath === null ? null : await tryCatch(() => pictureAt(savedPath));
  if (file?.ok === true && file.value !== null) return { type: 'image', mimeType: file.value.mediaType, data: file.value.data };
  return result === '' ? words('a picture Briefy could not read') : { type: 'image', mimeType: 'image/png', data: result };
};
/** What a finished picture is said as: where its file is, and the picture; else why there is none. */
export const madePicture = async (item: unknown): Promise<{ readonly output: string | readonly Block[]; readonly failed: boolean }> => {
  const read = made.safeParse(item).data;
  if (read?.status !== 'completed') return { output: `no picture was made${read?.failure?.type === 'usageLimitExceeded' ? ': the ChatGPT plan has none left for now' : ''}`, failed: true };
  const path = read.savedPath ?? null;
  return { output: [words(path === null ? 'Codex saved no file of it' : `saved to ${path}`), await pictureOf(path, read.result)], failed: false };
};
