// What the review pane accepts off the wire (R25: a client parses, it does not invent). The daemon sends hunks
// already cut from the diff and the report already written; this says what shape each must be in to be drawn,
// so a malformed answer is an empty pane and a sentence rather than a crash.
import { z } from 'zod';
import { usageWire } from '../harness/spend-usage.js';

const hunkSchema = z.object({
  index: z.number().int().nonnegative(),
  file: z.string(),
  added: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  at: z.number().int().nonnegative(),
  lines: z.array(z.string()),
});

/** One finding, in the one shape every surface that draws one accepts: the pane, and `/report`'s modal through
 *  `findingsResult`. Everything but the claim is defaulted — the store keeps a finding for its claim
 *  (`harness/findings.ts findingsIn`), so one missing `line` used to fail the parse and empty the whole list. */
const findingSchema = z.object({ path: z.string().default(''), line: z.number().default(0), severity: z.string().default('nit'), claim: z.string(), superseded: z.string().optional(), unfixed: z.string().optional(), fixed: z.string().optional() })
  .transform(({ superseded, unfixed, fixed, ...finding }) => ({ ...finding, ...(superseded === undefined ? {} : { superseded }), ...(unfixed === undefined ? {} : { unfixed }), ...(fixed === undefined ? {} : { fixed }) }));

/** What `task.findings` answers: the review's own list, which no board row carries (row 2). */
export const findingsResult = z.array(findingSchema);

/** What `task.cost` answers (the drive's row 6): what the whole task cost off the ledger, and whose the money
 *  was — `builder $0.78 · fix $0.24`. Numbers, not a sentence (R25): the screen writes dollars its own one
 *  way (`units.ts usd`), and a client that was handed prose could not right-align it. */
export const costResult = z.object({
  costUsd: z.number().default(0),
  shares: z.array(z.object({ role: z.string(), costUsd: z.number() })).default([]),
  /** Every review filed as its own task on this one, oldest first: the id and what it cost. Each carries this
   *  number on its own row too — naming them here answers "and what did reviewing it cost" without counting the
   *  same money twice inside `costUsd`. */
  reviews: z.array(z.object({ taskId: z.string(), costUsd: z.number() })).default([]),
  /** Its tokens by kind and model, tool calls and cache hits (the 2026-10-16 usage accounting), or why the ledger
   *  could not be summed. Absent from a daemon too old to send it. */
  usage: usageWire.or(z.object({ failed: z.string() })).optional(),
});

/** Everything the pane needs, in one answer: the change, what the reviewer said about it, and where the
 *  checkout is. Findings used to be re-parsed out of `/report`, which is written for a reader and stopped being
 *  JSON — so they were always empty. The checkout used to be scraped off the end of a sentence (R20 review). */
/** One changed file as git counts it. */
const countedFile = z.object({ file: z.string(), added: z.number().int().nonnegative(), removed: z.number().int().nonnegative() });

export const reviewAnswer = z.object({
  checkout: z.string().default(''),
  hunks: z.array(hunkSchema).default([]),
  /** Every file git changed, with its counts, where the answer is the diff pane's (2026-09-24, #83): the list is
   *  whole even where `hunks` holds only the files that fit, and a file past them is fetched when opened. */
  files: z.array(countedFile).optional(),
  /** The lock files the change holds, left out of `files` and of every count (`changes.ts quietIn`): said, not shown. */
  quiet: z.array(countedFile).optional(),
  /** What the task's checkout holds and its branch does not (`changes.ts leftSaid`). */
  uncommitted: z.array(z.string()).optional(),
  findings: z.array(findingSchema).default([]),
  /** The reviewer that ran, as its verdict named it; '' where the task has no review on record (T64 row 3). */
  reviewer: z.string().default(''),
});
