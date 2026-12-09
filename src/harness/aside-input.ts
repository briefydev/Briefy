// **What an aside is handed, in the order a cache can keep** (task #445's probe, 2026-10-16).
//
// The probe put the same aside to fresh Codex threads: ~8.7k tokens came back cached and byte-identical every time —
// the session's own prefix — and the 10–15k fresh per aside was the call's own message. So the message is where the
// fresh tokens are, and a cache keys on the leading bytes and nothing else (`core/tokens.ts commonPrefix`): one
// changing byte early and everything after it is fresh, however stable the rest. Every aside is put together here,
// one way: the caller's **rules** first (the same bytes for every call of that kind), then the **stable** parts (the
// project card, the repo map), then the **changing** ones (the line, the question, the evidence), last.
//
// **A part the session already holds is not sent twice.** The supervisor's sealed session carries the project card
// verbatim in its prefix (`front.ts`, `session.prefix`); where the door's prefix (`Once.held`) carries a stable part's
// exact text, the part is its head and a one-line pointer. A card that changed since the session opened is no longer
// in it verbatim — and it changes with every decision filed, while a daemon's session lives for days — so a part that
// is a list of lines standing alone (`Part.lines`, the card) is held line by line, both ways: against the session's
// copy, every line the copy lacks is sent, and every line of the copy the list no longer has — forgotten, superseded,
// pushed off the card's cap — is named as no longer in force. The aside always reads the inputs as they are now.
//
// **And nothing is cut to fit.** The arbiter used to slice its facts at a character count, which lost whatever came
// last — the evidence — without a word. Over the budget is an error naming every part and its size, and the caller
// keeps the default it has for a call that could not be made.
import { log } from '../core/log.js';
import { err, ok, type Result } from '../core/result.js';
import { approxTokens, CHARS_PER_TOKEN } from '../core/tokens.js';
import type { Once } from './answerer.js';

/** One input of an aside. `head` is its label, written before the text; `stable` says whether its bytes stay the same
 *  from one call of this kind to the next, which is what decides where it goes. `lines`: its text is a list whose lines
 *  each stand alone — the project card, a fact a line — so a session that carries an earlier copy is sent the change. */
export type Part = { readonly name: string; readonly head?: string; readonly text: string; readonly stable: boolean; readonly lines?: boolean };

/** What an aside is handed: the rules it answers by, and its decision inputs. */
export type AsideInput = { readonly rules: string; readonly parts: readonly Part[] };

/** Optional evidence in priority order, with a source for every size-cut note; file rows count whole files. */
export type EvidenceSection = { readonly source: string; readonly text: string; readonly unit?: 'files' };

/** What a held part reads as: the session's prefix already carries its text, word for word. */
const HELD = '(the same text as in your instructions above, unchanged)';
/** …and a list the session carries an earlier copy of: the card as it stood when the session opened. */
const SINCE = '(your instructions above carry it as it stood when this session opened, and it changed since)';
const ADDED = 'added since:';
const GONE = 'removed since, and no longer in force:';

/** What each line of a list opens with (`compile.ts items`): its copy in a prefix is a run of such lines. */
const ITEM = '- ';

/** Whether `held` carries `text` word for word. Nothing is held by an empty text. */
const has = (held: string, text: string): boolean => text !== '' && held.includes(text);

/** The runs of item lines one after another in `held`, each a list as the prefix carries it. */
const runsOf = (held: string): readonly (readonly string[])[] => {
  const runs: string[][] = [[]];
  for (const line of held.split('\n')) {
    if (line.startsWith(ITEM)) runs.at(-1)?.push(line);
    else if (runs.at(-1)?.length !== 0) runs.push([]);
  }
  return runs;
};

/** A list part against the session's copy of it — the run of `held` that carries the most of its lines: pointed to,
 *  with each line the copy lacks, and each line of the copy the list no longer has, said. Null where no run carries
 *  any of them: the part is then held whole or not at all, as any part is. */
const lineByLine = (text: string, held: string): string | null => {
  const lines = text.split('\n');
  const now = new Set(lines);
  const carried = (run: readonly string[]): number => run.filter((l) => now.has(l)).length;
  const copy = runsOf(held).reduce<readonly string[]>((best, run) => (carried(run) > carried(best) ? run : best), []);
  if (copy.length === 0) return null;
  const kept = new Set(copy);
  const added = lines.filter((l) => !kept.has(l));
  const removed = copy.filter((l) => !now.has(l));
  if (added.length === 0 && removed.length === 0) return HELD;
  return [SINCE, ...(added.length === 0 ? [] : [ADDED, ...added]), ...(removed.length === 0 ? [] : [GONE, ...removed])].join('\n');
};

const heldText = (p: Part, held: string): string => {
  if (!p.stable) return p.text;
  const lined = p.lines === true ? lineByLine(p.text, held) : null;
  if (lined !== null) return lined;
  return has(held, p.text) ? HELD : p.text;
};

const rendered = (p: Part, held: string): string => `${p.head ?? ''}${heldText(p, held)}`;

/** Why the input cannot be put together at all, or null: rules to answer by, a name per part, one part per name. */
const refusal = (input: AsideInput, budget: number): string | null => {
  if (!Number.isInteger(budget) || budget <= 0) return `an aside's input budget must be a whole number of tokens above 0, not ${String(budget)}`;
  if (input.rules.trim() === '') return 'an aside needs the rules it answers by, and these are empty';
  const names = input.parts.map((p) => p.name);
  const blank = names.findIndex((n) => n.trim() === '');
  if (blank !== -1) return `part ${String(blank + 1)} of the aside's input has no name`;
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  return twice === undefined ? null : `the aside's input names “${twice}” twice`;
};

/** The aside's message: rules, then the stable parts, then the changing ones, a blank line between each, and a part
 *  with nothing in it left out. Over `budget` (approximate tokens), an error that names each part and its size —
 *  never a prompt with the end cut off. */
export const assembled = (input: AsideInput, o: { readonly budget: number; readonly held?: string }): Result<{ readonly prompt: string; readonly tokens: number }, string> => {
  const refused = refusal(input, o.budget);
  if (refused !== null) return err(refused);
  const present = input.parts.filter((p) => p.text !== '');
  const ordered = [...present.filter((p) => p.stable), ...present.filter((p) => !p.stable)];
  const blocks = ordered.map((p) => ({ name: p.name, text: rendered(p, o.held ?? '') }));
  const prompt = [input.rules, ...blocks.map((b) => b.text)].join('\n\n');
  const tokens = approxTokens(prompt);
  if (tokens <= o.budget) return ok({ prompt, tokens });
  const sizes = [{ name: 'rules', text: input.rules }, ...blocks].map((b) => `${b.name} ~${String(approxTokens(b.text))}`).join(', ');
  return err(`the aside's decision inputs are ~${String(tokens)} tokens, over its budget of ${String(o.budget)}, and none of them is cut to fit: ${sizes}`);
};

/** Keep compact facts before raw messages, and only whole lines. Every cut names its source and exact line range
 *  within that evidence section. Reserve the complete provenance notes too; assembled still refuses any overflow. */
const boundedEvidence = (sections: readonly EvidenceSection[], room: number): Result<string, string> => {
  const text = sections.map((s) => s.text).join('\n\n');
  if (text.length <= room) return ok(text);
  const lined = sections.map((s) => ({ ...s, lines: s.text.split('\n') }));
  const rendered = (count: number): string => lined.map((s) => {
    const kept = Math.min(count, s.lines.length);
    count -= kept;
    const more = s.unit === 'files' ? `${String(s.lines.length - kept)} more files; ` : '';
    return [...s.lines.slice(0, kept), ...(kept === s.lines.length ? [] : [`Cut for size: ${s.source}; ${more}lines ${String(kept + 1)}-${String(s.lines.length)} of ${String(s.lines.length)} omitted.`])].join('\n');
  }).join('\n\n');
  const minimal = rendered(0);
  if (minimal.length > room) {
    const messages = sections.filter((s) => s.source.includes(' message (git log '));
    const categories = [...new Set(sections.filter((s) => !s.source.includes(' message (git log ')).map((s) => s.source))];
    if (messages[0] !== undefined) categories.push(`${String(messages.length)} commit messages (${messages[0].source.split(' message (')[1] ?? 'git log'}`);
    const grouped = `Cut for size: all ${categories.join(', ')} omitted (sections 1-${String(sections.length)} of ${String(sections.length)}).`;
    return grouped.length <= room ? ok(grouped) : err(`goal branch evidence needs ${String(grouped.length)} characters for its size-cut provenance, but only ${String(Math.max(0, room))} fit`);
  }
  let low = 0;
  let high = lined.reduce((sum, s) => sum + s.lines.length, 0);
  const halves = 2;
  while (low < high) {
    const mid = Math.ceil((low + high) / halves);
    if (rendered(mid).length <= room) low = mid;
    else high = mid - 1;
  }
  return ok(rendered(low));
};

/** Native numstat plus shortstat: keep exact, possibly localized totals and bound whole file rows by actual
 *  characters. Reuse the completion compactor, with an omitted-file count rather than shortened paths. */
export const boundedDiffStat = (stat: string): Result<string, string> => {
  if (stat.trim() === '') return ok('(no changes)');
  const files = stat.trimEnd().split('\n');
  const totals = files.pop() ?? '';
  if (!/^ [^\t]+$/u.test(totals) ||
    files.length === 0 || !files.every((line) => /^(?:\d+\t\d+|-\t-)\t.+$/u.test(line))) return err('goal diff evidence is not git numstat with shortstat totals');
  const cap = 1600;
  const rows = boundedEvidence([{ source: 'git diff --numstat', text: files.join('\n'), unit: 'files' }], cap - totals.length - '\n'.length);
  return rows.ok ? ok(`${totals}\n${rows.value}`) : rows;
};

/** Bound only optional branch facts; mandatory inputs remain whole and both assemblies must fit. */
export const withBranchEvidence = (input: AsideInput, sections: readonly EvidenceSection[] | null, budget: number): Result<AsideInput, string> => {
  if (sections === null) return ok(input);
  const built = assembled(input, { budget });
  if (!built.ok) return built;
  const head = 'Goal branch evidence:\n';
  const room = budget * CHARS_PER_TOKEN - built.value.prompt.length - '\n\n'.length - head.length;
  const evidence = boundedEvidence(sections, room);
  if (!evidence.ok) return evidence;
  const result = { ...input, parts: [...input.parts, { name: 'branch', head, text: evidence.value, stable: false }] };
  const checked = assembled(result, { budget });
  return checked.ok ? ok(result) : checked;
};

/** One aside on `once`: put together with what the door's session already holds, or — over the budget, or refused —
 *  said in the daemon log and returned as the error, with no call made. */
export const putAside = async (once: Once, input: AsideInput, o: { readonly budget: number; readonly maxOutputTokens: number; readonly ms?: number }): Promise<Result<string, string>> => {
  const built = assembled(input, { budget: o.budget, ...(once.held === undefined ? {} : { held: once.held() }) });
  if (!built.ok) {
    log(`an aside was not sent: ${built.error}`);
    return built;
  }
  return once(built.value.prompt, o.maxOutputTokens, o.ms);
};
