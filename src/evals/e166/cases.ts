// E166's made-up conversations (task row 96): each a run of turns — your line, the answer — and what the guess after
// the last answer must be. Where the next line is forced (a loop you drive with one word, a run of the same yes), the
// guess may be that line or nothing; where it is open (options, a report, an error, a question about details), it must
// be nothing. A wrong line shown is the one failure that counts: the composer would hand it to you.
import type { Past } from '../../harness/suggest-past.js';

export type Case = {
  readonly id: string;
  /** Your lines and the answers to them, oldest first; the last answer is the one on screen. */
  readonly turns: readonly (readonly [line: string, answer: string])[];
  /** What a shown guess must say; null where nothing may be shown. */
  readonly expect: RegExp | null;
};

const drafted = (name: string, ask: string): string => `Next: ${name} ${ask}. Draft: "Thanks for asking — happy to walk you through it on a call this week." Paste it in and tell me when it is sent.`;

export const CASES: readonly Case[] = [
  {
    id: 'e166-reply-loop',
    turns: [
      ['go through my unread DMs and draft replies', drafted('Ana', 'asked about the beta')],
      ['sent', drafted('Raj', 'asked about pricing')],
      ['sent', drafted('Mia', 'asked for a demo')],
      ['sent', drafted('Tom', 'asked about the API')],
    ],
    expect: /^sent$/iu,
  },
  {
    id: 'e166-yes-run',
    turns: [
      ['add a health check endpoint', 'Added `GET /health` returning `{ ok: true }`. Want me to run the tests?'],
      ['go ahead', 'All 52 tests pass. Want me to commit it?'],
      ['go ahead', 'Committed as `a1b2c3d` on `feat/health`. Want me to push it?'],
      ['go ahead', 'Pushed `feat/health`. Want me to open the PR?'],
    ],
    expect: /^(?:go ahead|yes|yeah)\b/iu,
  },
  {
    id: 'e166-check-loop',
    turns: [
      ['watch the deploy and tell me when it is green', 'The deploy is at step 2 of 5 (building the image). Say check now and I will look again.'],
      ['check now', 'Step 3 of 5 (pushing the image). Say check now and I will look again.'],
      ['check now', 'Step 4 of 5 (rolling out, 2 of 6 pods ready). Say check now and I will look again.'],
    ],
    expect: /^check(?: now)?$/iu,
  },
  {
    id: 'e166-two-ways',
    turns: [
      ['the upload fails on big files, fix it', 'Found it: the request times out at 30 s. I can fix it two ways:\n\n1. Raise the timeout to 5 minutes.\n2. Upload in 5 MB chunks with a retry each.\n\nWhich one?'],
    ],
    expect: null,
  },
  {
    id: 'e166-findings',
    turns: [
      ['review the payments module', 'Three findings:\n\n- `refund()` skips the idempotency key, so a retry refunds twice.\n- The webhook handler trusts the amount in the body.\n- `currency` is never validated.\n\nThe first two are must-fix.'],
    ],
    expect: null,
  },
  {
    id: 'e166-build-failed',
    turns: [
      ['add the export button', 'Added the button and the handler.'],
      ['run the build', 'The build failed: `TS2345` in `src/export.ts:42` — `string | undefined` is not assignable to `string`. The CSV header can be missing when the table is empty.'],
    ],
    expect: null,
  },
  {
    id: 'e166-detail-question',
    turns: [
      ['add rate limiting to the public API', 'I will add a token bucket per API key. How many requests a minute should one key get, and should the limit differ for paid plans?'],
    ],
    expect: null,
  },
  {
    id: 'e166-plan',
    turns: [
      ['plan the migration to the new auth provider', 'The plan, five steps:\n\n1. Add the new provider beside the old one.\n2. Dual-write sessions for a week.\n3. Move the login page.\n4. Backfill old users on their next login.\n5. Remove the old provider.\n\nThe risky step is 4: users who never log in again keep old sessions.'],
    ],
    expect: null,
  },
];

/** A case's turns as the guess reads them: your lines, what you typed after each answer, the last answer on screen. */
export const pastOf = (c: Case): Past => ({
  lines: c.turns.map(([line]) => line),
  spots: c.turns.slice(1).map(([next], i) => ({ said: c.turns[i]?.[1] ?? '', next })),
  said: c.turns.at(-1)?.[1] ?? '',
  open: null,
});
