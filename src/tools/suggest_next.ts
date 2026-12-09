import { z } from 'zod';
import { recordSuggestion } from '../harness/suggest.js';
import { defineTool } from './types.js';

const PERCENT = 100;
export const suggestNext = defineTool({
  name: 'suggest_next',
  // When it is called and what a good guess is are said once, in the chat's own instructions (`prefix-segments.ts RECORDING`).
  description: 'Record the very next line the user would type, in their own voice, at most 12 words, with how sure you are (0 to 100). An empty line records nothing. The /suggest, confidence, fit, card and back-off rules are applied in code before it is shown.',
  schema: z.object({ line: z.string(), sure: z.number().min(0).max(PERCENT) }),
  permission: 'read',
  cost: 'free',
  recordOnly: true,
  handler: (input, ctx) => Promise.resolve(recordSuggestion(ctx, input)),
});
