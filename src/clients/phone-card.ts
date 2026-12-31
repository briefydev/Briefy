// A card of work that runs as the user, as a registered phone reads and answers it: its whole text, the answers it offers
// there, and whether a signed answer is that phone's, to that card.
import { AS_YOU as AS_YOU_SAID } from '../workers/plain-card.js';
import type { z } from 'zod';
import { heldConfig } from '../core/config.js';
import { paths } from '../core/paths.js';
import { answerBytes, signedWith } from '../core/phone-key.js';
import { phonesKept, type KeptPhone } from '../core/phones-kept.js';
import { err, ok, type Result } from '../core/result.js';
import type { answerParams } from '../core/rpc.js';
import { isObject } from '../core/schema.js';
import type { AnswerEffects } from '../core/card-effects.js';
import { newSealKey } from '../core/seal.js';
import type { Asker } from '../harness/ask.js';
import { seenText } from '../core/seen-text.js';
import { CLI_OWN_ASKS } from '../core/words.js';
import type { SecretStore } from '../memory/store-secrets.js';
import { riskOf } from '../ui/forms.js';

export type Card = ReturnType<Asker['pending']>[number];
export type WholeCard = { readonly text: string; readonly options: readonly string[]; readonly kind: string; readonly several?: true; readonly effects?: AnswerEffects };

/** What a sealed answer carries through the relay, with room for the box around it. */
const WHOLE_BYTES = 700_000;
const HERE_ONLY = 'this card is answered in Briefy’s own terminal window';

/** Whether a phone may answer it at all: leave for a call, or a question put to the user. Every other card, such as a
 *  password, a plan or a deletion, is the terminal's. */
const forPhones = (c: Card): boolean => {
  if (c.here !== true || c.secret === true || c.options.length === 0 || c.kind === 'plan') return false;
  return c.kind === 'permission' ? c.detail !== undefined : c.toWorker === true || c.whole !== undefined;
};

/** The yes for this one call and the no: a yes that lasts is given at the terminal. */
const offered = (c: Card): readonly string[] => {
  const once = ['allow', 'deny'];
  return c.kind !== 'question' && once.every((o) => c.options.includes(o)) ? once : c.options;
};

const AS_YOU = 'Runs as you, with no sandbox';
const valueText = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v, null, '  '));
/** What the call was given, each part under its name and none of it cut. */
const givenLines = (given: unknown): readonly string[] => {
  if (given === undefined || given === null) return [];
  return isObject(given) ? Object.entries(given).flatMap(([name, v]) => (v === undefined ? [] : [`${name}: ${valueText(v)}`])) : [valueText(given)];
};

/** **What a card says of itself, top and bottom** (`card-effects.ts cardWords`): with a plain line, it leads with it, and
 *  a worker's card with its risk word and its reach after the call, so nothing the CLI wrote stands before what runs. A
 *  phone answers only a card that runs as you (`forPhones`): it says so first, unless its plain line, made by Briefy
 *  (`plain-card.ts plainAsYou`), says so itself. A chat's own card has no reach and no risk word. Without a plain line,
 *  the card reads as it did. */
type Framed = { readonly top: readonly string[]; readonly under: string; readonly bottom: readonly string[] };
const framed = ({ detail: d, cardWords: w }: Card): Framed => {
  const said = w?.said === undefined ? '' : `${w.said.by} says: “${w.said.text}”`, plain = w?.plain;
  const asYou = plain?.endsWith(`, ${AS_YOU_SAID}`) === true ? '' : AS_YOU;
  if (d === undefined) return { top: [asYou, plain ?? ''], under: '', bottom: [said] };
  const risk = riskOf(d.reach, { reversible: d.reversible });
  if (plain === undefined) return { top: [AS_YOU], under: `Reaches: ${d.reach} · ${risk}`, bottom: [said] };
  return { top: [asYou, `${plain} · ${risk}`], under: '', bottom: [said, `Reaches: ${d.reach}`] };
};

/** The card in words, what Briefy itself says of it before anything the call says. */
const textOf = (c: Card): string => {
  const where = [c.repo === undefined ? '' : `In ${c.repo}`, c.taskId === undefined ? '' : `task #${c.taskId}`].filter((w) => w !== '').join(', ');
  const { top, under, bottom } = framed(c);
  const costs = offered(c).flatMap((o) => { const cost = c.consequences?.[o]; return cost === undefined ? [] : [`${o}: ${cost}`]; });
  // Each part by itself: a return that ends one is not the end of a line.
  return [...top, where, c.cliOwn === true ? CLI_OWN_ASKS : '', under, ...costs, c.text, ...givenLines(c.whole?.() ?? c.input), ...bottom].filter((l) => l !== '').map((l) => seenText(l.toWellFormed())).join('\n');
};

/** The card for that phone, or why it is not given one. */
export const wholeCard = (phone: KeptPhone, c: Card): Result<WholeCard, string> => {
  if (!forPhones(c)) return err(HERE_ONLY);
  if (c.at === undefined || c.at <= phone.at) return err(`${HERE_ONLY}: it was raised before this phone was registered`);
  const text = textOf(c);
  if (new TextEncoder().encode(JSON.stringify(text)).length > WHOLE_BYTES) return err(`${HERE_ONLY}: it is too long to be shown whole on a phone`);
  const options = offered(c), effects = Object.fromEntries(options.flatMap((o) => { const does = c.effects?.[o]; return does === undefined ? [] : [[o, does]]; }));
  return ok({ text, options, kind: c.kind ?? '', ...(c.several === true ? { several: true } : {}), ...(Object.keys(effects).length === 0 ? {} : { effects }) });
};

/** Each card's own number, made as a phone first reads it and gone with the card. */
const numbers = new WeakMap<Card, string>();
export const numberOf = (c: Card): string => {
  const n = numbers.get(c) ?? newSealKey();
  numbers.set(c, n);
  return n;
};

type Answer = z.infer<typeof answerParams>;
/** The answer as it is signed, and each option it takes; none where the list and the card do not agree. */
const saidIn = ({ answer, picked }: Answer, { several }: Card): { readonly said: readonly string[]; readonly picks: readonly string[] } | null => {
  if (several === true) return picked === undefined ? null : { said: ['several', String(picked.length), ...picked], picks: picked };
  return picked === undefined ? { said: ['one', answer], picks: [answer] } : null;
};

/** Whether that phone signed this answer to this card, as the card stands here. */
const signedBy = async (phone: KeptPhone, p: Answer & { readonly signed: NonNullable<Answer['signed']> }, c: Card): Promise<boolean> => {
  const whole = wholeCard(phone, c), n = numbers.get(c), answer = saidIn(p, c);
  if (!whole.ok || n === undefined || answer?.picks.every((a) => whole.value.options.includes(a)) !== true) return false;
  const { relay } = await heldConfig(paths.config);
  const { text, kind } = whole.value;
  return signedWith(phone.key, p.signed.sig, await answerBytes({ daemonId: relay.id, keyId: phone.keyId, repo: c.repo ?? '', questionId: c.questionId, kind, n, text, said: answer.said }));
};

/** The registered phone that signed this answer to this card, by name; undefined for any other answer. */
export const signerOf = async (store: Pick<SecretStore, 'doorOf'>, p: Answer, c: Card | undefined): Promise<string | undefined> => {
  const { signed } = p, kept = (): KeptPhone | undefined => phonesKept(store).find((k) => k.keyId === signed?.keyId), phone = kept();
  if (signed === undefined || phone === undefined || c === undefined) return undefined;
  // Read again after the wait: a phone removed meanwhile answers nothing.
  return (await signedBy(phone, { ...p, signed }, c)) && kept()?.at === phone.at ? phone.name : undefined;
};
