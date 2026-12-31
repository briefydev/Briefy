// Words a chat's provider is sent are held to the chat's own reads: a mention of a file those keep is left as plain words.
// Every chat provider is opened through here: each user message is walled but for the line the person typed (`typed`),
// and so is a line steered into a turn.
// What is stored and shown stays the words as they were; only what a provider is sent is walled.
import { mentionReads } from '../tools/own.js';
import { walledBut, walledMentions } from '../workers/mention-wall.js';
import type { ChatMessage, ChatRequest, Provider, StreamEvent } from './types.js';

/** A provider sent only walled words: a stand-in for it in every other respect, its own fields and methods as they are. */
export const walledChat = (provider: Provider, cwd: string): Provider => {
  const wall = walledMentions({ reads: mentionReads(cwd) }, cwd);
  // `typed` is the wall's alone: no provider is sent it.
  const said = (m: ChatMessage): ChatMessage => {
    if (m.role !== 'user') return m;
    const { typed, ...rest } = m;
    return { ...rest, content: walledBut(wall, m.content, typed) };
  };
  const sent = (req: ChatRequest): ChatRequest => ({ ...req, messages: req.messages.map(said) });
  const ready = (req: ChatRequest): Promise<unknown> => Promise.all(req.messages.map((m) => (m.role === 'user' ? wall.ready(m.content) : Promise.resolve())));
  async function* walledStream(req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> { await ready(req); yield* provider.stream(sent(req), signal); }
  const stream: Provider['stream'] = (req, signal) => walledStream(req, signal);
  const steer: Provider['steer'] = provider.steer === undefined ? undefined : async (text, ref) => { await wall.ready(text); return (await provider.steer?.(wall(text), ref)) ?? false; };
  // Taken back by the words it was steered with.
  const unsteer: Provider['unsteer'] = provider.unsteer === undefined ? undefined : async (text) => { await wall.ready(text); return (await provider.unsteer?.(wall(text))) ?? false; };
  const own: Readonly<Record<string, unknown>> = { stream, steer, unsteer };
  // `target` is `this` to a getter: a provider with private fields would refuse the proxy.
  return new Proxy(provider, { get: (target, key): unknown => (typeof key === 'string' && Object.hasOwn(own, key) ? own[key] : (Reflect.get(target, key) as unknown)) });
};
