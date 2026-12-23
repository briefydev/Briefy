// Routines (2026-09-24, "beat Jev in every area"; Agentic Plan Caching, NeurIPS 2025; WALT, ICLR 2026): a goal done on
// a site is a routine of that site with blanks — the texts its goal spelled and its steps typed. "search flights from
// Zürich to London" kept is "search flights from {1} to {2}" for the next goal of that kind: the same steps, the
// blanks filled with the new goal's words, and no planner turn. Nothing new is stored: a routine is read off the
// flows the site keeps (`flows.ts`). A goal is matched by its words first — the routine's fixed words in order, the
// blanks anything — at no cost; failing that, one small call on the cheapest door picks among the site's routines
// closest to it and fills the blanks, or says none. A filled routine is new values on proven steps, not proof: the
// validator judges it every time, and a routine that stops is the planner's again, its source flow untouched.
import type { PlanStep } from './plan.js';
import type { Once } from '../harness/answerer.js';
import { GOAL } from '../core/budgets.js';
import { objectIn } from '../core/json.js';
import { z } from 'zod';

/** A kept flow as a routine is read off it: its goal and its steps. */
export type Source = { readonly goal: string; readonly steps: readonly PlanStep[]; /** The URL the goal ended on. */ readonly ended?: string; /** The requests its page made. */ readonly requests?: readonly Request[]; /** The goal's plan declared that reaching it pays. */ readonly pays?: true };
/** A request a page made, as a flow keeps it (`flows.ts`). */
type Request = { readonly method: string; readonly url: string; readonly type: string };
/** A routine: the source, the texts its goal spelled that its steps typed (the blanks, in the goal's order), and the
 *  pattern a goal of its kind matches. */
export type Routine = { readonly source: Source; readonly values: readonly string[]; readonly pattern: RegExp; readonly shape: string; readonly address: Address | null; readonly reads: readonly Read[] | null };
/** A request of a routine's, with its blanks where its address carries them — the site's own API asked by the
 *  new words (Beyond Browsing, ACL 2025: an agent that calls the API where it can beats one that only browses). */
type Read = { readonly request: Request; readonly address: Address | null };
/** The address a routine ended on with its blanks in it, as the site wrote them (WALT's "URL promotion"): the text
 *  around each blank, and how each blank was written — so a goal of its kind is one navigate. */
type Address = { readonly parts: readonly string[]; readonly writes: readonly Write[] };
type Write = (v: string) => string;
/** A routine filled for a goal: the steps to run, and what was put in the blanks. */
export type Filled = { /** The routine's goal pays, so a goal of its kind does. */ readonly pays?: true; readonly steps: readonly PlanStep[]; readonly from: string; readonly values: readonly string[]; readonly how: 'words' | 'chosen'; /** The steps are the routine's address, filled. */ readonly direct: boolean; /** The routine ran to done with other words before — judged then — so its own checks are proof now, as a kept flow's are. */ readonly proven: boolean; /** The site's own requests with the new words, when the routine only read: its checks can be answered with no tab. */ readonly reads: readonly Request[] | null };

/** A blank's longest fill: a city, a name, a query — never a paragraph. */
const VALUE_CHARS = 100;
/** The fixed words a routine needs beyond its blanks: fewer, and any goal would match it. */
const FIXED_WORDS = 2;
/** The routines put to the small call at most: the ones sharing the most fixed words with the goal. */
const CANDIDATES = 5;
/** The share of a routine's fixed words a goal must have to be put to the small call at all. */
const NEAR = 0.5;
/** The kept flows of one routine's shape that make it proven: its first, and one more with other words. */
const PROVEN_BY = 2;

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/\s+/gu, '\\s+');
const wordsOf = (s: string): readonly string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w !== '');

/** The texts the steps typed that the goal spells, in the order the goal says them — each once. */
const blanksOf = (source: Source): readonly string[] => {
  const goal = source.goal.toLowerCase();
  const typed = source.steps.flatMap((s) => (s.step === 'type' && s.secret === undefined && s.text.trim() !== '' ? [s.text.trim()] : []));
  return [...new Set(typed.filter((t) => goal.includes(t.toLowerCase())))].sort((a, b) => goal.indexOf(a.toLowerCase()) - goal.indexOf(b.toLowerCase()));
};

/** The routine a kept flow is, or null: nothing it typed is in its goal, or too few fixed words are left around the
 *  blanks to tell one goal from another. */
export const routineOf = (source: Source): Routine | null => {
  const values = blanksOf(source);
  if (values.length === 0) return null;
  const parts: string[] = [];
  let rest = source.goal;
  for (const v of values) {
    const at = rest.toLowerCase().indexOf(v.toLowerCase());
    if (at === -1) return null;
    parts.push(rest.slice(0, at));
    rest = rest.slice(at + v.length);
  }
  parts.push(rest);
  if (wordsOf(parts.join(' ')).length < FIXED_WORDS) return null;
  const pattern = new RegExp(`^\\s*${parts.map(escaped).join('(.+?)')}\\s*[.!?]*\\s*$`, 'iu');
  return { source, values, pattern, shape: parts.map((p, i) => (i === 0 ? p : `{${String(i)}}${p}`)).join('').trim(), address: addressOf(source.ended ?? '', values), reads: readsOf(source.requests ?? [], values) };
};

/** How a site writes a word in its address: URL-encoded or as it is, a space as + or as %20 — as typed, or lower-cased. */
type Way = { readonly encoded: boolean; readonly plus: boolean; readonly lower: boolean };
const writeOf = (w: Way): Write => (v) => {
  const cased = w.lower ? v.toLowerCase() : v;
  const coded = w.encoded ? encodeURIComponent(cased) : cased.replace(/ /gu, '%20');
  return w.plus ? coded.replace(/%20/gu, '+') : coded;
};
const WAYS: readonly Way[] = [true, false].flatMap((encoded) => [true, false].flatMap((lower) => [true, false].map((plus) => ({ encoded, plus, lower }))));

/** The way a blank is written where it stands: a value with no space says nothing of how a space is written, so it
 *  is written as the part of the address it stands in writes one — + in the query, %20 in the path. */
const wayAt = (url: string, at: number, value: string): Way | null => {
  const found = WAYS.filter((w) => url.startsWith(writeOf(w)(value), at));
  const first = found[0];
  if (first === undefined || value.includes(' ')) return first ?? null;
  const inQuery = url.lastIndexOf('?', at) !== -1;
  return { ...first, plus: inQuery };
};

/** The address with every blank found in it, in order, as the site wrote it — or null: no address kept, one on no web
 *  page, or a blank it does not carry (Google Flights keeps its search in a code, not in words). */
const addressOf = (ended: string, values: readonly string[]): Address | null => {
  if (!/^https?:\/\//u.test(ended)) return null;
  const parts: string[] = [];
  const writes: Write[] = [];
  let from = 0;
  for (const v of values) {
    const hit = WAYS.map((w) => ended.indexOf(writeOf(w)(v), from)).filter((at) => at !== -1).sort((a, b) => a - b)[0];
    const way = hit === undefined ? null : wayAt(ended, hit, v);
    if (hit === undefined || way === null) return null;
    parts.push(ended.slice(from, hit));
    writes.push(writeOf(way));
    from = hit + writeOf(way)(v).length;
  }
  parts.push(ended.slice(from));
  return { parts, writes };
};

/** A routine's requests as reads: only where every request it made was a GET — it changed nothing on the site — and
 *  one of them asked by its words; else null, and a goal of its kind needs its page. */
const readsOf = (requests: readonly Request[], values: readonly string[]): readonly Read[] | null => {
  if (requests.length === 0 || requests.some((r) => r.method !== 'GET')) return null;
  const reads = requests.map((request) => ({ request, address: addressOf(request.url, values) }));
  return reads.some((r) => r.address !== null) ? reads : null;
};

/** An address with the new values written in, as the site wrote the old. */
const written = (a: Address, values: readonly string[]): string => a.parts.map((p, i) => `${p}${i < values.length ? (a.writes[i] ?? ((v: string) => v))(values[i] ?? '') : ''}`).join('');

/** The routine's address with the new values written as the site writes them, and the checks its steps ended on. */
const directSteps = (r: Routine, a: Address, values: readonly string[]): readonly PlanStep[] => {
  const url = written(a, values);
  const checks = filledSteps(r, values).filter((s) => s.step === 'expect');
  return [{ step: 'navigate', url }, ...checks];
};

/** A routine filled: its address when it has one, else its steps. */
const filledFor = (r: Routine, values: readonly string[], o: { readonly how: Filled['how']; readonly proven: boolean }): Filled => {
  const reads = r.reads === null ? null : r.reads.map((x) => (x.address === null ? x.request : { ...x.request, url: written(x.address, values) }));
  const pays: Pick<Filled, 'pays'> = r.source.pays === true ? { pays: true } : {};
  const base = { from: r.source.goal, values, how: o.how, proven: o.proven, reads, ...pays };
  return r.address === null ? { ...base, steps: filledSteps(r, values), direct: false } : { ...base, steps: directSteps(r, r.address, values), direct: true };
};

const fits = (values: readonly string[]): boolean => values.every((v) => v.trim() !== '' && v.length <= VALUE_CHARS);

/** The routine's steps with the new values in its blanks: a typed text, a picked option, a waited or checked word
 *  that carried the old value carries the new one — an element named by more than the value (an option "Zürich,
 *  Switzerland") is named by the new value alone, and the runner finds it by the words it contains. */
export const filledSteps = (r: Routine, values: readonly string[]): readonly PlanStep[] => {
  /** The blank a text carries, and the new value for it — null when it carries none. */
  const blankIn = (text: string): { readonly old: string; readonly to: string } | null => {
    const i = r.values.findIndex((v) => text.toLowerCase().includes(v.toLowerCase()));
    const old = r.values[i];
    const to = values[i];
    return old === undefined || to === undefined ? null : { old, to };
  };
  /** The old value inside the text replaced by the new one: what a typed text becomes. */
  const within = (text: string): string => {
    const b = blankIn(text);
    return b === null ? text : text.replace(new RegExp(escaped(b.old), 'iu'), b.to);
  };
  /** The whole text the new value, when it carried the old: what a word to find or to check becomes. */
  const whole = (text: string): string => blankIn(text)?.to ?? text;
  return r.source.steps.map((s) => filledStep(s, { within, whole }));
};

/** One step with its blank filled. */
type Fill = { readonly within: (t: string) => string; readonly whole: (t: string) => string };
const filledStep = (s: PlanStep, f: Fill): PlanStep => {
  if (s.step === 'type') return s.secret === undefined ? { ...s, text: f.within(s.text) } : s;
  if (s.step === 'select') return { ...s, value: f.whole(s.value) };
  if (s.step === 'wait' || s.step === 'expect') return filledWord(s, f);
  return 'name' in s && typeof s.name === 'string' && s.ref === undefined ? { ...s, name: f.whole(s.name) } : s;
};

/** A wait for words, or a check of them: the word the new value. */
const filledWord = (s: Extract<PlanStep, { step: 'wait' | 'expect' }>, f: Fill): PlanStep => {
  if (s.step === 'wait') return s.signal === 'text' && s.value !== undefined ? { ...s, value: f.whole(s.value) } : s;
  return s.fact === 'text' ? { ...s, value: f.whole(s.value) } : s;
};

/** A goal of a routine's kind, by its words: the fixed words in order and the blanks filled — null when it is not. */
export const byWords = (r: Routine, goal: string): readonly string[] | null => {
  const m = r.pattern.exec(goal);
  const values = m === null ? null : m.slice(1).map((v) => v.trim().replace(/^["'“”]|["'“”]$/gu, ''));
  return values !== null && fits(values) ? values : null;
};

/** How much of a routine's fixed words the goal has. */
const nearness = (r: Routine, goal: string): number => {
  const fixed = wordsOf(r.shape.replace(/\{\d+\}/gu, ' '));
  const have = new Set(wordsOf(goal));
  return fixed.length === 0 ? 0 : fixed.filter((w) => have.has(w)).length / fixed.length;
};

const PICKED = z.object({ routine: z.number().int(), values: z.array(z.string()).optional() });

const RULES = 'A goal came for a website. Below are routines this site has done before, each with blanks {1}, {2}… If the goal asks exactly what one routine does — the same thing, only with other values in the blanks — answer {"routine": <its number>, "values": ["value for {1}", "value for {2}", …]} with the values as the goal says them. If the goal asks anything more, less or different from every routine (another action, another page, an extra condition), answer {"routine": 0}. JSON only.';

/** The one small call: which routine, with what in its blanks — or none. */
const chosen = async (cheap: Once, goal: string, near: readonly Routine[]): Promise<{ readonly r: Routine; readonly values: readonly string[] } | null> => {
  const prompt = [RULES, '', `Goal: ${goal}`, '', ...near.map((r, i) => `${String(i + 1)}. ${r.shape}`)].join('\n');
  const said = await cheap(prompt, GOAL.judgeTokens, GOAL.judgeMs);
  if (!said.ok) return null;
  const shaped = PICKED.safeParse(objectIn(said.value));
  if (!shaped.success) return null;
  const values = (shaped.data.values ?? []).map((v) => v.trim());
  const r = near[shaped.data.routine - 1];
  if (r === undefined) return null;
  return values.length === r.values.length && fits(values) ? { r, values } : null;
};

/** The site's routine for a goal, filled: by its words, else by the small call among the nearest — or null. */
/** The site's routine for a goal by its words alone — no call — or null. */
export const routineByWords = (goal: string, sources: readonly Source[]): Filled | null => {
  const routines = sources.flatMap((s) => routineOf(s) ?? []);
  for (const r of routines) {
    const values = byWords(r, goal);
    if (values !== null) return filledFor(r, values, { how: 'words', proven: proven(r, routines) });
  }
  return null;
};

/** A routine the site has run to done with other words too — two kept flows of its shape — so it is proven. */
const proven = (r: Routine, all: readonly Routine[]): boolean => all.filter((x) => x.shape === r.shape).length >= PROVEN_BY;

export const routineFor = async (goal: string, sources: readonly Source[], cheap: Once): Promise<Filled | null> => {
  const routines = sources.flatMap((s) => routineOf(s) ?? []);
  const worded = routineByWords(goal, sources);
  if (worded !== null) return worded;
  const near = routines.map((r) => ({ r, n: nearness(r, goal) })).filter((x) => x.n >= NEAR).sort((a, b) => b.n - a.n).slice(0, CANDIDATES).map((x) => x.r);
  if (near.length === 0) return null;
  const pick = await chosen(cheap, goal, near);
  return pick === null ? null : filledFor(pick.r, pick.values, { how: 'chosen', proven: proven(pick.r, routines) });
};
