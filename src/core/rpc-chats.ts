// The daemon's calls about a folder's chats: which it has, and going on with one (`memory/chats.ts`).
import { z } from 'zod';

/** How many chats `chat.list` gives where it is not told. */
const CHATS_DEFAULT = 50;
/** `chat.list`: the newest `limit` of this folder's chats that hold a line sent to them. */
export const chatListParams = z.object({ limit: z.number().int().positive().default(CHATS_DEFAULT) });
/** A chat as it is listed: its id, the first line sent to it, cut with `…` where long, and who sent it where not the
 *  person's own composer; when that line came and when the chat was last spoken in; whether it is the one open. */
export type ChatRow = { readonly id: number; readonly first: string; readonly from?: string; readonly at: number; readonly last: number; readonly open: boolean };
/** `chat.open`: go on with another chat of this folder, by its id in `chat.list`. */
export const chatOpenParams = z.object({ id: z.number().int().nonnegative() });
