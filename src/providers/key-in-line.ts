// **A key typed or pasted into a line is held back before anything keeps or sends it.** Every line comes in through
// `front.run`, and a line there is stored and handed to a model. One that holds a key, in the shapes `/key` already
// checks (`key-paste.ts keyPaste`), stops there: a card asks whether to keep the key sealed, send the line anyway, or
// drop it. Nothing on it is a new list of key shapes: a vendor's own shape decides.
import type { Result } from '../core/result.js';
import { KEYS, type KeySpec } from './keys.js';
import { keyPaste } from './key-paste.js';

/** Every key shape is made of these characters: anything else ends a word, so a key in quotes, after `=` or inside JSON is one word. */
const NOT_KEY = /[^\w-]+/u;

export type HeldKey = { readonly spec: KeySpec; readonly key: string };

/** The keys in a line, once each: each word `/key` would take for a vendor. */
export const keysIn = (line: string): readonly HeldKey[] => {
  const found: HeldKey[] = [];
  for (const word of line.split(NOT_KEY)) {
    const spec = KEYS.find((k) => keyPaste(k, word).ok);
    if (spec !== undefined && !found.some((f) => f.key === word)) found.push({ spec, key: word });
  }
  return found;
};

const SEND = 'Send the line anyway';
const DROP = 'Don’t send it';

export type KeyHeldDeps = {
  /** The card. Undefined for a line from afar (a phone, a chat app): a key is kept at the terminal. */
  readonly ask?: (text: string, options: readonly string[], outcomes: Readonly<Record<string, string>>) => Promise<string>;
  /** `/key`'s own keep: checked with its vendor, then sealed (`harness/key-door.ts`). */
  readonly keep: (spec: KeySpec, key: string) => Promise<Result<string, string>>;
};

/** What a line holding a key says instead of going on, and the line as it is shown and stored, the key named and never
 *  written. Null: no key, or you said to send it as typed. */
export const keyHeld = async (line: string, d: KeyHeldDeps): Promise<{ readonly input: string; readonly said: string } | null> => {
  const held = keysIn(line);
  const first = held[0];
  if (first === undefined) return null;
  const names = [...new Set(held.map((h) => h.spec.name))].join(' and ');
  const input = held.reduce((shown, h) => shown.split(h.key).join(`[${h.spec.name}]`), line);
  const notSent = `Not sent: your line had an API key in it (${names}), so no model saw it.`;
  const word = first.spec.words[0] ?? first.spec.vendor;
  if (d.ask === undefined) return { input, said: `${notSent} Keys are kept at the terminal: /key ${word} there opens a hidden box.` };
  const keep = held.length === 1 ? `Keep it as my ${first.spec.name}` : 'Keep them as my API keys';
  const answer = await d.ask(`Your line has an API key in it (${names}). Nothing was sent to the model.`, [keep, SEND, DROP], {
    [keep]: 'checked with its vendor and kept sealed on this machine; the line is not sent',
    [SEND]: 'the line goes to the model as typed, key and all',
    [DROP]: 'nothing sent, nothing kept',
  });
  if (answer === SEND) return null;
  if (answer !== keep) return { input, said: `${notSent} /key ${word} keeps a key in a hidden box.` };
  const kept: string[] = [];
  for (const h of held) {
    const one = await d.keep(h.spec, h.key);
    kept.push(one.ok ? one.value : one.error);
  }
  return { input, said: `${kept.join('\n')}\nYour line was not sent.` };
};

/** A line with no key goes on at once, in the same tick, so it is queued before anything reads the queue; only a line
 *  holding one waits on `keyHeld` (the 0.1.5 release run, 2026-12-11: a status read found no line waiting). */
export const keyGate = <T>(line: string, d: KeyHeldDeps, held: (h: { readonly input: string; readonly said: string }) => Promise<T>, pass: () => Promise<T>): Promise<T> =>
  keysIn(line).length === 0 ? pass() : keyHeld(line, d).then((h) => (h === null ? pass() : held(h)));
