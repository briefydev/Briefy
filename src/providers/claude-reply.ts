// The reply a tool's result already was (`claude-own.ts`), said in the chat's stream as the model's own words are.
import type { StreamEvent } from './types.js';

type News<S> = { readonly seen: S; readonly out: readonly StreamEvent[] };

/** `seen.sawDelta`: whether the turn has said words already, which the reply then starts a paragraph after. */
export const repliedIn = <S extends { readonly sawDelta: boolean }>(news: News<S>, reply: string | null): News<S> =>
  reply === null ? news : { seen: { ...news.seen, sawDelta: true }, out: [...news.out, { type: 'delta', text: news.seen.sawDelta ? `\n\n${reply}` : reply }] };
