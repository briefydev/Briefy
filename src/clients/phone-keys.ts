// A phone registered to answer the cards of work that runs as the user: its offer, the six digits typed at Briefy's own
// terminal, and what a registered phone reads of a card. The relay alone carries these calls (`daemon.ts dialRelay`).
import { z } from 'zod';
import { codeOf, commitOf, keyIdOf } from '../core/phone-key.js';
import { keepPhone, phonesKept, PHONES_MOST, removePhone } from '../core/phones-kept.js';
import { fit } from '../core/fit.js';
import { err, mapOk, ok, type Result } from '../core/result.js';
import { cardParams } from '../core/rpc.js';
import { isObject } from '../core/schema.js';
import { newSealKey } from '../core/seal.js';
import { seenText } from '../core/seen-text.js';
import type { Asker } from '../harness/ask.js';
import type { Route } from '../harness/serve.js';
import { taking, type Handler } from '../harness/taking.js';
import type { SecretStore } from '../memory/store-secrets.js';
import { numberOf, wholeCard, type Card } from './phone-card.js';

const OFFER_MS = 120_000;
const NAME_CHARS = 64;
const KEY_CHARS = 128;
const word = z.string().min(1).max(KEY_CHARS);
const keyParams = z.discriminatedUnion('step', [
  z.object({ step: z.literal('offer'), name: z.string(), key: word, commit: word }),
  z.object({ step: z.literal('open'), keyId: word, a: word }),
  z.object({ step: z.literal('state'), keyId: word }),
]);
type Step<S extends z.infer<typeof keyParams>['step']> = Extract<z.infer<typeof keyParams>, { readonly step: S }>;

const NO_OFFER = 'this phone has no open offer: start again on the phone';
const NOT_REGISTERED = 'this phone is not registered to answer cards of work that runs as you';
/** A name on one line; a long one ends in the mark that there is more of it. */
const nameOf = (said: string): string => {
  const { text, left } = fit(said.toWellFormed().replace(/[\s\p{Cc}]+/gu, ' ').trim(), NAME_CHARS);
  return seenText(left === 0 ? text : `${text}…`);
};
const cardText = (name: string): string =>
  `Let the phone “${name}” answer cards of your own work?\nIt will be able to allow commands that run as you, with no sandbox. Type the six digits the phone shows; anything else ends this.`;

type Offer = Step<'offer'> & { readonly keyId: string; readonly b: string; readonly until: number; readonly off: AbortController; opened: boolean };
export type PhoneKeysDeps = {
  readonly store: Pick<SecretStore, 'doorOf' | 'keepDoor'>;
  /** The machine's own asker: a phone is no project's. */
  readonly ask: Asker['ask'];
  readonly cards: () => readonly Card[];
  /** The list of registered phones changed. */
  readonly changed: () => void;
  readonly log: (line: string) => void;
  readonly now?: () => number;
};

export const phoneKeys = (d: PhoneKeysDeps): { /** `route` as a phone calls it, with what a registered one may ask. */ readonly route: (daemonId: string, route: Route) => Route; readonly remove: Handler } => {
  const now = d.now ?? Date.now;
  let offer: Offer | null = null;
  const end = (o: Offer | null): void => {
    o?.off.abort();
    if (offer === o) offer = null;
  };
  const live = (keyId: string): Offer | null => {
    if (offer !== null && now() >= offer.until) end(offer);
    return offer?.keyId === keyId ? offer : null;
  };

  const offered = async (p: Step<'offer'>): Promise<Result<unknown, string>> => {
    const keyId = await keyIdOf(p.key), name = nameOf(p.name), kept = phonesKept(d.store);
    if (keyId === null || name === '') return err('phone.key needs the phone’s name and its public key');
    if (kept.length >= PHONES_MOST && !kept.some((k) => k.keyId === keyId)) return err(`${String(PHONES_MOST)} phones are registered already: remove one in Settings at your Mac`);
    end(offer);
    offer = { ...p, name, keyId, b: newSealKey(), until: now() + OFFER_MS, off: new AbortController(), opened: false };
    return ok({ b: offer.b, expires: offer.until });
  };

  /** The digits asked for at the terminal, once. */
  const asked = async (o: Offer, code: string, cut: AbortSignal | undefined): Promise<void> => {
    const signal = AbortSignal.any([o.off.signal, AbortSignal.timeout(OFFER_MS), ...(cut === undefined ? [] : [cut])]);
    const said = await d.ask(cardText(o.name), [], { kind: 'question', here: true, signal });
    const good = live(o.keyId) === o && !signal.aborted && said.replace(/\s/gu, '') === code;
    end(o);
    if (!good) return;
    const kept = keepPhone(d.store, { keyId: o.keyId, key: o.key, name: o.name, at: now() });
    if (kept.ok) d.changed();
    else d.log(`phone: “${o.name}” is not registered — ${kept.error}`);
  };

  const opened = async (p: Step<'open'>, daemonId: string, cut: AbortSignal | undefined): Promise<Result<unknown, string>> => {
    const o = live(p.keyId);
    if (o === null || o.opened) return err(NO_OFFER);
    o.opened = true;
    if ((await commitOf(p.a)) !== o.commit) end(o);
    const code = await codeOf({ daemonId, key: o.key, a: p.a, b: o.b });
    if (live(p.keyId) !== o) return err(NO_OFFER);
    void asked(o, code, cut);
    return ok({ state: 'waiting' });
  };

  const stateOf = (keyId: string): string => (live(keyId) !== null ? 'waiting' : phonesKept(d.store).some((k) => k.keyId === keyId) ? 'registered' : 'none');
  const key = (daemonId: string): Handler => taking(keyParams, 'phone.key needs {step} with its fields', (p, _who, _terminal, cut) => {
    if (p.step === 'offer') return offered(p);
    return p.step === 'open' ? opened(p, daemonId, cut) : ok({ state: stateOf(p.keyId) });
  });

  const whole = taking(cardParams.extend({ keyId: word }), 'card.whole needs {questionId, keyId}', (p) => {
    const phone = phonesKept(d.store).find((k) => k.keyId === p.keyId), card = d.cards().find((c) => c.questionId === p.questionId);
    if (phone === undefined) return err(NOT_REGISTERED);
    return card === undefined ? err('that card is closed') : mapOk(wholeCard(phone, card), (w) => ({ ...w, n: numberOf(card) }));
  });

  return {
    route: (daemonId, route) => {
      const own = new Map([['phone.key', key(daemonId)], ['card.whole', whole]]);
      return (method, params) => {
        const next = own.get(method) ?? route(method, params);
        if (method !== 'status' || next === null) return next;
        return async (...asks) => mapOk(await next(...asks), (v) => (isObject(v) ? { ...v, phoneKeys: true } : v));
      };
    },
    remove: taking(z.object({ keyId: word }), 'phone.remove needs {keyId}', async (p, who) => {
      if ((await who?.()) !== 'here') return err('a phone is removed in Briefy’s own terminal window on this machine');
      const removed = removePhone(d.store, p.keyId);
      if (removed.ok) d.changed();
      return mapOk(removed, () => 'removed');
    }),
  };
};
