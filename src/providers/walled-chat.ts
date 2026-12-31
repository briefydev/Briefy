// Words a chat's provider is sent are held to the chat's own reads: a mention of a file those keep is left as plain words.
// Every chat provider is opened through here: each user message is walled but for the line the person typed (`typed`),
// and so is a line steered into a turn.
// What is stored and shown stays the words as they were; only what a provider is sent is walled.
import { mentionReads } from '../tools/own.js';
import { heldInOrder, walledBut, walledMentions } from '../workers/mention-wall.js';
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
  /** What the request's messages still wait for: null where they name no place left to ask. */
  const ready = (req: ChatRequest): Promise<void> | null => {
    const waits = req.messages.flatMap((m) => (m.role === 'user' ? [wall.ready(m.content)] : [])).filter((w) => w !== null);
    return waits.length === 0 ? null : Promise.all(waits).then(() => undefined);
  };
  async function* walledStream(waits: Promise<void>, req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> { await waits; yield* provider.stream(sent(req), signal); }
  // A message that names no place left to ask reaches the provider in the same tick, as it did before any wall.
  const stream: Provider['stream'] = (req, signal) => { const waits = ready(req); return waits === null ? provider.stream(sent(req), signal) : walledStream(waits, req, signal); };
  // Steers, and their taking back, keep the order and the tick they were made in (`mention-wall.ts heldInOrder`).
  const order = heldInOrder(), { steer: steerOn, unsteer: unsteerOn } = provider;
  const steer: Provider['steer'] = steerOn === undefined ? undefined : (text, ref) => Promise.resolve(order(wall.ready(text), () => steerOn.call(provider, wall(text), ref)));
  // Taken back by the words it was steered with.
  const unsteer: Provider['unsteer'] = unsteerOn === undefined ? undefined : (text) => Promise.resolve(order(wall.ready(text), () => unsteerOn.call(provider, wall(text))));
  const own: Readonly<Record<string, unknown>> = { stream, steer, unsteer };
  // `target` is `this` to a getter: a provider with private fields would refuse the proxy.
  return new Proxy(provider, { get: (target, key): unknown => (typeof key === 'string' && Object.hasOwn(own, key) ? own[key] : (Reflect.get(target, key) as unknown)) });
};
