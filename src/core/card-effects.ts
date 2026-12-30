// What each answer of a card does, as data beside its words.
import { z } from 'zod';
import { wireEnum } from './schema.js';

/** What each answer of a card does, keyed by the answer: leaves things as they are, allows once, or grants until `until`. */
export const answerEffects = z.record(z.string(), z.object({ does: wireEnum(['none', 'once', 'lasting']), until: z.string().optional() }));
export type AnswerEffects = Readonly<Record<string, { readonly does: 'none' | 'once' | 'lasting'; readonly until?: string }>>;
