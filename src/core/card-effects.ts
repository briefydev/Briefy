// What each answer of a card does, as data beside its words.
import { z } from 'zod';
import { wireEnum } from './schema.js';

/** What each answer of a card does, keyed by the answer: leaves things as they are, allows once, or grants until `until`. */
export const answerEffects = z.record(z.string(), z.object({ does: wireEnum(['none', 'once', 'lasting']), until: z.string().optional() }));
export type AnswerEffects = Readonly<Record<string, { readonly does: 'none' | 'once' | 'lasting'; readonly until?: string }>>;

/** **A card's words beside its call**: its first line in plain words, made from what Briefy holds of the call as data
 *  (`workers/plain-card.ts`), and what the CLI says the call does, in its own words and under its name. One home for
 *  every card, a worker's and the chat's own; a client that does not know it draws the card without them. */
export const cardWords = z.object({ plain: z.string().optional(), said: z.object({ by: z.string(), text: z.string() }).optional() });
export type CardWords = { readonly plain?: string | undefined; readonly said?: { readonly by: string; readonly text: string } | undefined };
