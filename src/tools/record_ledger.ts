import { z } from 'zod';
import { recordLedger } from '../harness/ledger-read.js';
import { defineTool } from './types.js';

const quote = z.object({ words: z.string(), replaces: z.number().int().positive().nullable().default(null) });
const ids = z.array(z.number().int().positive()).default([]);

export const ledgerRecord = defineTool({
  name: 'record_ledger',
  // When it is called, and that nothing is written after it, is said once, in the chat's own instructions
  // (`prefix-segments.ts RECORDING`); a call made before the reply is refused by the order of events (`turn-records.ts`).
  description: 'Record what a later turn must honour: a choice, rule or fact about their work the user stated (decisions, facts), a promise of yours for later (commitments), each quoted word for word, and open ledger IDs finished or dropped. replaces names an open item superseded by a quote. Empty lists record nothing. Quotes, open IDs and the daily bound are checked in code.',
  schema: z.object({ decisions: z.array(quote).default([]), facts: z.array(quote).default([]), commitments: z.array(quote).default([]), done: ids, dropped: ids }),
  permission: 'read',
  cost: 'io',
  recordOnly: true,
  handler: (input, ctx) => Promise.resolve(recordLedger(ctx, input)),
});
