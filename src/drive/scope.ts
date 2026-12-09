// Scope, not jail (T5, D6): the browser is never jailed, and each goal has an origin scope of its own, derived
// and never shown — where the goal started, every origin the goal names, and loopback for a `run` task, whose
// app is the dev server on this machine. A plan that leaves the scope is read here before a step of it runs:
// a navigate outside it followed by nothing but reads is refused and logged — the page's own text is where
// such a step comes from (D8: injection is contained by scope, cards and untrusted page text), and a read the
// caller wants is `read(url)`, which names its URL itself — and one followed by a write is one card, in every
// profile (D7: a write on an unnamed external origin is one of full-auto's three cards).
import { isLoopbackUrl } from '../harness/hosts.js';
import type { PlanStep } from './plan.js';

export type Scope = { readonly origins: ReadonlySet<string>; readonly loopback: boolean };

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"')\]]+/giu;
/** A bare host in a goal — `stripe.com`, `app.example.org` — read as https. A word with a dot and a letter after
 *  it: `v1.2` and `file.ts` are not hosts, `docs.stripe.com` is. */
const HOST_IN_TEXT = /(?<![\w./@-])(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app|ai|co|edu|gov|uk|de|fr|jp|in|us|me|sh)\b(?![\w.-])/giu;

const originOf = (text: string): string | null => {
  try {
    const u = new URL(text);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
};

/** Where a goal starts, as the flows key it (T8): a URL's origin, or the text itself — an app on a phone. */
export const siteOf = (start: string): string => originOf(start) ?? start;

/** Every web URL a text spells out, whole. */
export const urlsIn = (text: string): readonly string[] => [...new Set([...text.matchAll(URL_IN_TEXT)].map((m) => m[0]).filter((u) => originOf(u) !== null))];

/** Every origin a text names: its URLs, and its bare hosts as https. */
/** The first address a line names, as a tab would open it: a URL as written (its closing punctuation left off), else a
 *  bare host as https — null when it names none. The punctuation is matched from its first mark only: tried from each
 *  of them, an address of 20,000 dots cost the square of its length, on a line the front reads ahead (2026-10-01). */
export const addressIn = (text: string): string | null => {
  const url = [...text.matchAll(URL_IN_TEXT)][0]?.[0].replace(/(?<![.,;:!?])[.,;:!?]+$/u, '');
  if (url !== undefined) return url;
  const host = [...text.matchAll(HOST_IN_TEXT)][0]?.[0];
  return host === undefined ? null : `https://${host}`;
};

export const originsIn = (text: string): readonly string[] => {
  const urls = [...text.matchAll(URL_IN_TEXT)].map((m) => originOf(m[0]));
  const hosts = [...text.replace(URL_IN_TEXT, ' ').matchAll(HOST_IN_TEXT)].map((m) => originOf(`https://${m[0]}`));
  return [...new Set([...urls, ...hosts].filter((o): o is string => o !== null))];
};

/** The scope of one goal: where it starts, what it names, and this machine's own servers for a `run` task. */
export const scopeOf = (o: { readonly goal: string; readonly start: string | null; readonly mode: string }): Scope => {
  const start = o.start === null ? null : originOf(o.start);
  const origins = new Set([...(start === null ? [] : [start]), ...originsIn(o.goal)]);
  return { origins, loopback: o.mode === 'run' || (o.start !== null && isLoopbackUrl(o.start)) };
};

export const inScope = (scope: Scope, url: string): boolean => {
  const origin = originOf(url);
  return origin !== null && (scope.origins.has(origin) || (scope.loopback && isLoopbackUrl(url)));
};

/** The steps that change a page: what makes leaving the scope a card rather than a refusal. */
const WRITES: ReadonlySet<PlanStep['step']> = new Set(['click', 'tap', 'type', 'key', 'select', 'pointer', 'drag', 'upload', 'drop', 'paste', 'keys', 'code']);

export const isWrite = (s: PlanStep): boolean => s.step !== 'navigate' && s.step !== 'ask' && WRITES.has(s.step);

/** Whether the steps after a navigate write on the page it lands on — up to the next navigate. */
export const writesAfter = (steps: readonly PlanStep[], at: number): boolean => {
  const rest = steps.slice(at + 1);
  const next = rest.findIndex((s) => s.step === 'navigate');
  return (next === -1 ? rest : rest.slice(0, next)).some(isWrite);
};

/** What a scope is called in a card or a log line: its origins, or "this machine" for a run task's. */
export const scopeSaid = (scope: Scope): string => [...(scope.loopback ? ['this machine'] : []), ...scope.origins].join(', ') || 'nowhere yet';
