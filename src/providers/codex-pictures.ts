// The pictures Codex makes in your own chat: whether the thread may make them, and what the chat shows of one.
import { z } from 'zod';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { AppServer } from './codex-app.js';
import { valueAt } from './codex-imposed.js';
import { pictureAt } from './picture.js';

/** The feature of Codex that makes pictures. */
const PICTURES = 'image_generation';

const login = z.object({ account: z.object({ type: z.string() }) });
const ON_A_KEY = 'Codex makes no pictures in this chat: it is signed in with an API key, where each picture is billed. On a ChatGPT plan it makes them.';
const PLAN = 'chatgpt', KEY = 'apiKey';
/** The kind of login of a process, or undefined where Codex names none. */
const loginOf = async (server: AppServer): Promise<string | undefined> => {
  const account = await server.call('account/read', { refreshToken: false });
  return account.ok ? login.safeParse(account.value).data?.account.type : undefined;
};
/** Whether the login of the thread's process makes pictures, and what the chat is told where it does not. Only a ChatGPT
 *  plan does: a login Codex does not name could be billed for each. */
export const picturesOn = async (server: AppServer): Promise<{ readonly on: boolean; readonly said: readonly string[] }> => {
  const type = await loginOf(server);
  return { on: type === PLAN, said: type === KEY ? [ON_A_KEY] : [] };
};
/** Whether a ChatGPT plan pays for what this process runs, or why that is not so. */
export const planPays = async (server: AppServer): Promise<Result<void, string>> => {
  const type = await loginOf(server);
  if (type === PLAN) return ok(undefined);
  return err(type === KEY ? 'Codex is signed in with an API key, which a goal would be billed to' : 'Codex does not say that a ChatGPT plan pays for it');
};
/** A thread's features, with pictures left as your own Codex settings have them where its login makes them. */
export const withPictures = (features: Readonly<Record<string, boolean>>, o: { readonly pictures: boolean }): Readonly<Record<string, boolean>> =>
  o.pictures ? Object.fromEntries(Object.entries(features).filter(([name]) => name !== PICTURES)) : { ...features, [PICTURES]: false };
/** Why a thread open with pictures cannot stay so: its process has another login now, which can bill each. Null where it
 *  can, and where Codex names no login: one that could not be read is no reason to end what runs in the thread. */
export const picturesBilled = async (server: AppServer, open: unknown, now: unknown): Promise<string | null> => {
  const off = (settings: unknown): boolean => valueAt(settings, ['config', 'features', PICTURES]) === false;
  const type = off(now) && !off(open) ? await loginOf(server) : undefined;
  if (type === undefined || type === PLAN) return null;
  return type === KEY ? 'Codex is signed in with an API key now, where each picture is billed' : `Codex has another sign-in now (${type}), which may bill each picture`;
};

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
