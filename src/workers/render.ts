// A brief is structure; a prompt is a vendor's idiom (A12, M16 16.2). Until now the two were the same string:
// `briefLine` produced one shape and every worker got it, so improving the wording for one vendor changed it for
// all of them, and nothing downstream could read the brief back except by re-parsing prose it had itself written.
//
// The brief stays structured all the way to the adapter, and the adapter renders it. That is the whole idea, and
// it is what makes prompt shaping possible without a vendor's phrasing leaking into the contract: R1 hashes the
// prefix for cache identity, so the *shape* must be a fixed template per vendor, never a model re-deciding the
// format each turn.
import type { Intent } from '../core/intent.js';
import type { ReportContext } from './report.js';

export type Section = { readonly name: string; readonly text: string };

/** What a worker is given, before anyone decides how to say it. */
export type StructuredBrief = {
  /** A report context for the adapter; no runner path supplies one since the lean loop was removed. */
  readonly report?: ReportContext;
  readonly intent: Intent;
  /** **The stable head** (M17 E6): the segments that are the same bytes for every task of this repo — the
   *  project card, and whatever else a brief puts in front of the ask. Said first, so a provider's prompt cache
   *  has a prefix to hit on the second task of a repo. Every renderer must keep them in front of the intent;
   *  a renderer that leads with the task hands every task a prefix no other task shares. */
  readonly prefix: readonly Section[];
  /** The rest of the compiled segments, already capped (R14) — the spec, task rules, siblings, handoff. */
  readonly context: readonly Section[];
  /** The output contract for this mode: a report, or a review's findings. Stable — every implement task in
   *  every repo is given the same words — so it rides the head with the rules rather than trailing the ask
   *  (M17 E6). A contract read before the task is how a system prompt has always worked. */
  readonly contract: string;
  /** Standing rules that are neither context nor contract — the worktree rule, the rules file, the fan-out cap.
   *  Constant per mode, so they lead the stable head. */
  readonly rules: readonly string[];
};

const section = (heading: string, body: string): string => (body.trim() === '' ? '' : `${heading}\n${body.trim()}`);

const listed = (items: readonly string[]): string => items.map((i) => `- ${i}`).join('\n');

/** Markdown with headings — what a vendor that reads a `.md` rules file from the worktree expects, and what its
 *  own documentation is written in. */
export const asMarkdown = (b: StructuredBrief): string =>
  [
    section('## Rules', listed(b.rules)),
    section('## Output', b.contract),
    ...b.prefix.map((c) => section(`## ${c.name}`, c.text)),
    `## Task\n${b.intent.task}`,
    section('## Constraints', listed(b.intent.constraints)),
    section('## Done when', listed(b.intent.doneWhen)),
    ...b.context.map((c) => section(`## ${c.name}`, c.text)),
  ]
    .filter((s) => s !== '')
    .join('\n\n');

/** Flat labelled lines — no headings, no nesting. What the raw harness sends to an API model, where the prompt
 *  is one user message and markdown structure buys nothing but tokens. */
const labelled = (sections: readonly Section[]): readonly string[] => sections.filter((c) => c.text.trim() !== '').map((c) => `${c.name}: ${c.text.trim()}`);

export const asLines = (b: StructuredBrief): string =>
  [
    ...b.rules,
    b.contract,
    ...labelled(b.prefix),
    b.intent.task,
    ...b.intent.constraints.map((c) => `Constraint: ${c}`),
    ...b.intent.doneWhen.map((d) => `Done when: ${d}`),
    ...labelled(b.context),
  ]
    .filter((l) => l.trim() !== '')
    .join('\n');

/** How a brief is said, per vendor. The default is markdown because every CLI worker reads a markdown rules
 *  file; the raw harness overrides it. A vendor that wants a different shape changes one function here and
 *  nothing else in the system moves. */
export type Render = (brief: StructuredBrief) => string;
