// **The effort dial**: one word per repo — `low`, `medium`, `high`, `xhigh`, `max` — and only where you chose one here.
// With none chosen Briefy passes no effort at all, and each CLI thinks at the level its own settings give it. A chosen
// word goes to every worker and to the chat, at the nearest level the model offers (`levelFor`); `low` is also where
// fast mode may run.
import { factsOf } from '../providers/catalog.js';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
/** The word for no choice here (`/effort own`, the settings dialog): each CLI's own level again. */
export const OWN_EFFORT = 'own';
/** What Briefy asks of a model it calls itself on a key where you chose nothing: no CLI's setting could say there. */
export const KEY_EFFORT: Effort = 'medium';

/** A word the dial knows, or null. A file written by a newer build reads as none chosen, never as an error. */
export const asEffort = (word: string): Effort | null => EFFORTS.find((e) => e === word.trim().toLowerCase()) ?? null;

/** The levels a vendor's model is asked at. `xhigh` and `max` are sent only to a model whose provider lists them
 *  (`levelFor`). */
export type ModelEffort = Effort;

const ORDER: readonly ModelEffort[] = EFFORTS;
/** The highest level every model that takes an effort takes; `xhigh` and `max` are some models' only. */
const EVERY = 'high';

/** The level a model is actually asked at, from what its provider said it takes (`catalog.ts factsOf`): the wanted
 *  level where it is offered, else the nearest one under it, else the nearest above — and null where the model
 *  takes no effort at all (the plan's Haiku, 2026-09-25), so nothing is sent that it would refuse. A model the
 *  provider has not described yet is asked at the wanted level up to `high`: the vendor's own default is the only
 *  other choice, and `xhigh` or `max` is sent only where the provider listed it. */
export const levelFor = (wanted: ModelEffort, offered: readonly string[] | null): ModelEffort | null => {
  if (offered === null) return ORDER.indexOf(wanted) > ORDER.indexOf(EVERY) ? EVERY : wanted;
  const takes = ORDER.filter((l) => offered.includes(l));
  if (takes.length === 0) return null;
  const at = ORDER.indexOf(wanted);
  return takes.filter((l) => ORDER.indexOf(l) <= at).at(-1) ?? takes[0] ?? null;
};

/** The word you chose, as one leg's model is asked it. */
export const legEffort = (chosen: Effort, model: string | null): ModelEffort | null => levelFor(chosen, factsOf(model ?? '')?.efforts ?? null);

/** Fast mode — Opus served at up to 2.5× the output speed, billed to usage credits and never to the plan — is a
 *  `low` thing only, and only after the owner has said yes to its card, which is asked once and remembered. */
export const FAST_YES = 'yes';
export const FAST_NO = 'no';
export const wantsFast = (dial: Effort | null, answer: string): boolean => dial === 'low' && answer === FAST_YES;

/** The fast-mode answer as a word you can type back (`/effort fast ask|yes|no`, the settings dialog): `ask` is the
 *  answer not given yet — the card asks the next time a folder goes to `low` — and it is kept as ''. */
export const FAST_ASK = 'ask';
export const FAST_WORDS = [FAST_ASK, FAST_YES, FAST_NO] as const;
export const fastWordOf = (kept: string): string => (kept === FAST_YES || kept === FAST_NO ? kept : FAST_ASK);

/** What each word buys: `/effort` says them all, the settings dialog the one you are on. */
export const EFFORT_SAID: Readonly<Record<Effort, string>> = {
  low: 'fastest · lighter reasoning',
  medium: 'balances speed and depth',
  high: 'deeper reasoning',
  xhigh: 'deeper still, for long work',
  max: 'the deepest reasoning a model offers · uses tokens fastest',
};
/** What no choice means, said wherever the dial is. */
export const OWN_SAID = 'none chosen · each CLI keeps the level its own settings give';

/** What `/effort` says: the word in force and what each word buys. */
export const effortLine = (e: Effort | null): string => `effort ${e ?? `${OWN_EFFORT} · ${OWN_SAID}`} · ${EFFORTS.map((w) => `${w} = ${EFFORT_SAID[w]}`).join(' · ')}`;
