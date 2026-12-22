// Rung B of D3 (T8, "network replay"): while a goal browses, the requests its page makes are recorded beside
// the flow — the verb, the URL, the answer's type — and a later run of the same goal, when the flow is one a
// replay can answer, makes those requests again through the extension as the user and reads the site's answers
// instead of its page: no tab, no load, no model turn, a hundred milliseconds. A flow a replay can answer
// reads and checks and does nothing else — no click, no key, nothing typed, no write on the wire — and every
// check of it is a `text`, since words are what an answer has; a flow with an act runs its steps (rung C). A
// request answered otherwise than 2xx, or a check's words missing from every answer, falls to rung C with the
// reason said. Writes are recorded so the flow is known to make them, and never replayed.
import { GOAL } from '../core/budgets.js';
import { shownOf } from '../core/fit.js';
import type { Replayed } from '../drive/drive.js';
import type { Kept, Request } from '../drive/flows.js';
import type { PlanStep } from '../drive/plan.js';
import { siteOf } from '../drive/scope.js';
import { CALL_TIMEOUT_MS } from './protocol.js';
import type { Link } from './execute.js';

const OK_FROM = 200;
const OK_TO = 299;
/** The answers a replay can read words from. */
const READABLE: ReadonlySet<string> = new Set(['json', 'html', 'text']);
/** A step that acts on the page: a flow with one is not a replay's to answer. */
const ACTS: ReadonlySet<PlanStep['step']> = new Set(['click', 'tap', 'hover', 'type', 'key', 'select', 'scroll', 'swipe', 'navigate', 'ask']);

/** Whether the flow is one a replay can answer: no act, every check by words, no write on the wire, and
 *  something to replay. */
export const replayable = (kept: Kept): boolean => kept.requests.length > 0 && kept.steps.every((s) => !ACTS.has(s.step) && (s.step !== 'expect' || s.fact === 'text')) && kept.requests.every((r) => r.method === 'GET');

/** The requests worth making again: the GETs on the flow's own site whose answers have words. */
export const toReplay = (kept: Kept, start: string): readonly Request[] => {
  const site = siteOf(start);
  return kept.requests.filter((r) => r.method === 'GET' && READABLE.has(r.type) && siteOf(r.url) === site);
};

/** Why a replay fell: the first answer that was not 2xx, else the first check whose words no answer has —
 *  or null when it held. */
export const fell = (kept: Kept, results: readonly { readonly url: string; readonly status: number; readonly text: string }[]): string | null => {
  const bad = results.find((r) => r.status < OK_FROM || r.status > OK_TO);
  if (bad !== undefined) return `GET ${bad.url} answered ${bad.status === 0 ? 'nothing' : String(bad.status)}`;
  const words = results.map((r) => r.text.toLowerCase());
  const missing = kept.steps.find((s) => s.step === 'expect' && !words.some((w) => w.includes(s.value.toLowerCase())));
  return missing?.step === 'expect' ? `“${missing.value}” is in none of the ${String(results.length)} answers` : null;
};

/** An answer's words as they are read on: where the door cut them, how many are missing and where they are — said
 *  only after the checks were looked for, so no check is found in these words of Briefy's. */
const wordsOf = (r: { readonly url: string; readonly text: string; readonly left?: number | undefined }): string =>
  r.left === undefined ? r.text : `${r.text}\n${shownOf({ shown: r.text.length, total: r.text.length + r.left, unit: 'characters', more: `the rest is at ${r.url}` })}`;

/** Rung B on the paired Chrome: the kept flow's requests made again by the extension, as the user. */
export const replayOn =
  (link: Link, start: string) =>
  async (kept: Kept): Promise<Replayed> => {
    if (!replayable(kept)) return { held: false, why: null };
    const requests = toReplay(kept, start);
    if (requests.length === 0) return { held: false, why: 'none of the flow’s requests is on its own site' };
    const answered = await link.ask({ type: 'replay', requests: requests.map((r) => ({ url: r.url })) }, { extraMs: Math.min(CALL_TIMEOUT_MS, GOAL.settleMs) });
    if (!answered.ok) return { held: false, why: answered.error };
    if (answered.value.of !== 'replay') return { held: false, why: answered.value.of === 'error' ? answered.value.text : 'the wrong answer came back' };
    const why = fell(kept, answered.value.results);
    return why === null ? { held: true, words: answered.value.results.map(wordsOf).join('\n') } : { held: false, why };
  };
