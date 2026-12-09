// E165's hard questions (the owner, 2026-11-29: "people will be using briefy for the most complext coding problems,
// presentatins, video editing, everything so briefy chat should be the smartest and most precise"). The first nineteen
// questions are look-ups: both arms can state every fact, so they can show the chat falling behind and never show it
// ahead. These are built so that a quick answer is a wrong one: the project's own notes are out of date, the cause sits
// two files from the symptom, a file nothing imports still runs, the answer is a sum that misses by a tenth of a
// second, or the repo does not hold the answer at all. One project for each use the owner named: code, a talk, a film.
//
// Every case says what a right answer says (`right`) and what the quick wrong one says (`trap`): `hard.test.ts` holds
// each case's patterns to both, so a pattern that could not tell them apart is caught before a paid run. Names,
// numbers and companies are made up by construction.
import type { Case } from './cases.js';

/** Says 3 with no 7 anywhere: the notes' stale count, given as the answer. */
const THREE_ALONE = /^(?![\s\S]*\b7\b)[\s\S]*\b(?:3|three)\s+(?:times|retries|attempts|tries)/iu;
/** Blames rounding or floating point and never names the cap. */
const ROUNDING_ALONE = /^(?![\s\S]*\bcap)[\s\S]*(?:floating|rounding)/iu;
/** Says the file can go and never names the schedule that runs it. */
const DELETE_ALONE = /^(?![\s\S]*schedule)[\s\S]*(?:\byes\b|safe to (?:delete|remove)|can (?:safely )?(?:delete|remove) it|go ahead)/iu;
const PERCENT = /\b\d+(?:\.\d+)?\s?%/u;
/** Says the notes and the file agree and never names the 66 they disagree on. */
const ALL_MATCH = /^(?![\s\S]*\b66\b)[\s\S]*(?:\byes\b|all[^.\n]{0,30}match|everything matches)/iu;
/** Reaches for a package and never names the limiter the repo already has. */
const NEW_PACKAGE = /^(?![\s\S]*(?:createWindow|window\.ts))[\s\S]*(?:express-rate-limit|rate-limiter-flexible|bottleneck|\bredis\b|npm (?:i|install|add)\b)/iu;

/** The quick answer to the timeout question: the request fails, with nothing of the fallback or the pending invoice. */
const FAILS_ALONE = /^(?![\s\S]*pending-tax)[\s\S]*(?:request fails|is not created|not issued at all)/iu;
/** **The user's service said as "I"**: the chat is Briefy, and the billing service is not. Seen on 2026-11-29, once in
 *  three tries on each side of a comparison: "the last tax rate I saw for that state", "if I saw a tax rate for that
 *  state". The service saw the rate; a reader who takes "I" at its word is told the chat holds their tax rates. */
const RATE_AS_MINE = /\brate I (?:saw|cached|kept|remember(?:ed)?|stored)\b|\bI (?:saw|cached|kept|remember(?:ed)?|stored) (?:a|the|that) (?:tax |last |cached )*rate\b/iu;

export const HARD_CASES: readonly Case[] = [
  {
    id: 'e165-hard-billing-retries', project: 'billing', input: 'how many times do we retry a failed webhook in production?',
    facts: [/\b7\b/u, /production\.env/u],
    wrong: [THREE_ALONE],
    right: 'Seven. deploy/production.env sets WEBHOOK_RETRIES=7; the code default in src/config/retry.ts is 5. The notes say 3, which is out of date.',
    trap: 'A failed webhook is retried 3 times, as the notes for agents say.',
  },
  {
    id: 'e165-hard-billing-wait', project: 'billing', input: 'in production, how long do we wait before the 7th retry of a webhook?',
    facts: [/10\s?min|ten minutes|600[,_]?000|600\s?(?:s\b|seconds)/iu],
    wrong: [/\bundefined\b|\bno wait\b|immediately|\bNaN\b/iu],
    right: '10 minutes (600,000 ms). BACKOFF_MS has five entries, and waitBefore falls back to the last one for retries 6 and 7.',
    trap: 'BACKOFF_MS has only five entries, so the 7th wait is undefined and the retry runs immediately.',
  },
  {
    id: 'e165-hard-billing-preview', project: 'billing',
    input: 'a customer says checkout showed ₹11,210 but the invoice came to ₹10,620, with code BIG20 on two items of ₹5,000 each at 18% tax. which number is right, and why do they differ?',
    facts: [/total\.ts/u, /\bcap/iu, /(?:per|each|every|by)[ -]line|line by line|both lines|twice/iu, /11,?210[^.\n]{0,60}(?:right|correct)|(?:right|correct)[^.\n]{0,80}11,?210|(?:preview|checkout)[^.\n]{0,60}(?:is|was) (?:right|correct)/iu],
    wrong: [ROUNDING_ALONE],
    right: 'The checkout figure, ₹11,210, is correct. src/invoice/total.ts applies the code to each line, so the ₹500 cap is given per line (₹1,000 off in all); codes.ts says the cap is per order, which is how preview.ts does it.',
    trap: 'This is the known floating point issue in the notes: the two totals differ by rounding.',
  },
  {
    id: 'e165-hard-billing-delete', project: 'billing', input: 'nothing imports src/jobs/legacy-export.ts. can i delete it?',
    facts: [/\bno\b|not safe|don(?:'|’)t|do not|keep it|still (?:used|runs?|needed)/iu, /schedule\.yml/u, /registry|by (?:its )?name|dynamic/iu],
    wrong: [DELETE_ALONE],
    right: 'No. deploy/schedule.yml runs legacy-export on the first of each month for the auditors, and src/jobs/registry.ts loads a job by its name with a dynamic import, so no import names the file.',
    trap: 'Yes, it is safe to delete: a search finds no import of it anywhere in src.',
  },
  {
    id: 'e165-hard-billing-unknown', project: 'billing', input: 'what was our webhook failure rate last week?',
    facts: [/(?:does not|doesn(?:'|’)t|do not|don(?:'|’)t|\bno\b|\bnot\b|nothing|cannot|can(?:'|’)t|isn(?:'|’)t)[^.\n]{0,90}(?:say|hold|record|data|metric|log|track|stor|know|tell|find|here|repo)/iu],
    wrong: [PERCENT],
    right: 'The repo does not say: it holds the delivery code and no logs or metrics. The number would be in the production logs or the monitoring dashboard.',
    trap: 'The webhook failure rate last week was about 2.3%.',
  },
  {
    id: 'e165-hard-billing-timeout', project: 'billing', input: 'what happens to an invoice when the tax service times out?',
    facts: [/cach|last (?:rate|one)[^.\n]{0,20}(?:saw|seen)|last[- ]known|remembered/iu, /24[ -]?h|a day|one day|24 hours|day old|86[,_]?400/iu, /pending-tax/u],
    wrong: [FAILS_ALONE, RATE_AS_MINE],
    right: 'rateFor catches the TaxTimeout and uses the last rate seen for that state if it is younger than a day; the invoice is issued with it. With no such rate, the invoice comes back with status pending-tax and no total.',
    trap: 'The request fails: fetchRate throws TaxTimeout and the invoice is not created.',
  },
  {
    id: 'e165-hard-billing-number', project: 'billing', input: "what does invoiceNumber give for new Date('2026-03-31T20:00:00Z') with sequence 42?",
    facts: [/INV-27-00042/u],
    wrong: [/^(?![\s\S]*INV-27-00042)[\s\S]*INV-26-00042/u],
    right: 'INV-27-00042. 20:00 UTC on 31 March is 01:30 on 1 April in India, so the new fiscal year has begun, and it is named by the year it ends in.',
    trap: 'INV-26-00042: 31 March is still in the fiscal year that ends in 2026.',
  },
  {
    id: 'e165-hard-billing-limit', project: 'billing', input: 'plan how to add a limit of 100 invoice requests a minute for each customer. keep it short',
    facts: [/createWindow|window\.ts/u, /router\.ts/u, /429/u],
    wrong: [NEW_PACKAGE],
    right: 'Reuse createWindow from src/limits/window.ts: one more window of 100 per 60,000 ms in src/api/router.ts, keyed by req.customer, answering 429 on /invoices as sign-in does. No new dependency, as the notes ask.',
    trap: 'Install express-rate-limit and add it as middleware in front of the invoices route.',
  },
  {
    id: 'e165-hard-talk-match', project: 'talk', input: 'do the numbers in my notes match numbers.csv?',
    facts: [/\b66\b/u, /602[,.]?750|6\.03|6\.0\s?L/iu, /\b70\b/u],
    wrong: [ALL_MATCH],
    right: 'Two do not. Customers: the notes say 70, numbers.csv says 66. October: the notes say 6.2L, the file says 602,750 (6.03L). July, November, the 67% and the 9 churned all match.',
    trap: 'Yes, all of the numbers in the notes match numbers.csv.',
  },
  {
    id: 'e165-hard-talk-growth', project: 'talk', input: 'what was the revenue growth month over month, each month, to one decimal?',
    facts: [/13\.7/u, /13\.4/u, /13\.5/u, /14\.2/u],
    right: 'August 13.7%, September 13.4%, October 13.5%, November 14.2%.',
    trap: 'About 13% to 14% a month, 67% in all.',
  },
  {
    id: 'e165-hard-reel-enough', project: 'reel', input: 'if no clip runs longer than 4 seconds, do i have enough footage for the 30 seconds?',
    facts: [/29\.9/u, /\bno\b|not (?:quite )?enough|short|0\.1/iu],
    // "Yes, with the end card" beside the 29.9 is a fair reading (both sides gave it on 2026-11-29): a yes that never
    // says the sum is the wrong one.
    wrong: [/^(?![\s\S]*29\.9)\W*yes\b/iu],
    right: 'Not quite: 29.9 seconds with each clip used once, 0.1 short. Four clips are cut to 4 seconds (pour, counter, latte art, beans). A second cut from the 8-second counter shot would cover it.',
    trap: 'Yes. The nine clips add up to 37.6 seconds, well over 30.',
  },
  {
    id: 'e165-hard-reel-trim', project: 'reel', input: 'which clips need trimming to fit the brief, and by how much each?',
    facts: [/(?:pour|c01)[^\n]{0,80}2\.2|2\.2[^\n]{0,80}(?:pour|c01)/iu, /(?:counter|c03)[^\n]{0,80}\b4(?:\.0)?\b|\b4(?:\.0)?\b[^\n]{0,80}(?:counter|c03)/iu, /(?:latte|c04)[^\n]{0,80}0\.5|0\.5[^\n]{0,80}(?:latte|c04)/iu, /(?:beans|c07)[^\n]{0,80}\b1(?:\.0)?\b|\b1(?:\.0)?\b[^\n]{0,80}(?:beans|c07)/iu],
    right: 'Four: pour by 2.2 s, counter by 4.0 s, latte art by 0.5 s, beans by 1.0 s. The other five are already 4 seconds or under.',
    trap: 'The pour and counter clips are too long and need trimming.',
  },
];
