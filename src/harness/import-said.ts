// `/import` (task row 52): what you already taught your own CLIs, kept as Briefy's memory — once, on your word. The
// readers (`workers/taught.ts`) find what you taught; this splits it into lines, shows every one of them on a card
// before anything is kept, and then hands each line to the curator, the one writer (R16), through the same door a
// line typed into the composer takes (`memory/keep.ts`): a rule goes through your-own-words and compiles to the
// enforcer that holds it, a line already known is reconfirmed rather than doubled, and the kept ones carry the file
// they came from. Not one file it reads is written. A line the repo taught — its own files, a CLI's notes for it — is
// kept for this repo alone; one of yours in a CLI's home, for every repo (row 53).
import { basename } from 'node:path';
import { importedReach, type Reach } from '../memory/compile.js';
import { normalise, type Curator } from '../memory/curator.js';
import { IMPORTED, kindOf, proposeLine } from '../memory/keep.js';
import type { MemoryKind } from '../memory/kinds.js';
import { readOwnWords } from '../memory/own-words.js';
import { heldBy, heldWhere, memoryRef } from '../memory/rules.js';
import type { Store } from '../memory/store.js';
import { plural } from '../core/words.js';
import type { Taught, TaughtHere } from '../workers/taught.js';
import type { Asker } from './ask.js';

export type ImportDeps = {
  /** The repo this front serves; '' on a folder git has never seen, where there is no repo to import for. */
  readonly repo: string;
  /** What the answer reads back how much of the import a brief carries from (`compile.ts importedReach`). */
  readonly store: Store;
  readonly curator: Curator;
  readonly asker: Pick<Asker, 'ask'>;
  /** What was taught for this repo, read only once the command runs (`taughtFor`); a test hands its own. */
  readonly taught: () => TaughtHere;
};

/** The two answers. `import` is the word on the row you press, so the row says what it is about to do. */
const IMPORT = 'import';
const NOT_NOW = 'not now';

// ── the lines a file teaches ────────────────────────────────────────────────────────────────────────────────

const FENCE = /^\s*(?:```|~~~)/u;
const HEADING = /^#{1,6}\s/u;
const ITEM = /^(?:[-*+]|\d{1,9}[.)])\s+/u;
const CODE = /^(?: {4}|\t)/u;
/** A bold lead-in, `**Find what exists.** Search…`: only at the start, and only around words. A `**` anywhere else is
 *  the line's own — a glob's, in a rule that names the files it is about. */
const BOLD_LEAD = /^\*\*([^*`]+)\*\*(?=\s|$)/u;
const COMMENT_OPEN = '<!--';
const COMMENT_CLOSE = '-->';

/** The text with its comments out: a comment is a note to whoever edits the file. One pass, front to back. */
const uncommented = (text: string): string => {
  let kept = '';
  let from = 0;
  for (let open = text.indexOf(COMMENT_OPEN); open >= 0; open = text.indexOf(COMMENT_OPEN, from)) {
    kept += text.slice(from, open);
    const close = text.indexOf(COMMENT_CLOSE, open + COMMENT_OPEN.length);
    if (close < 0) return kept;
    from = close + COMMENT_CLOSE.length;
  }
  return kept + text.slice(from);
};

type Reading = { readonly done: readonly string[]; readonly open: readonly string[]; readonly fenced: boolean };

const closed = (r: Reading): Reading => (r.open.length === 0 ? r : { ...r, done: [...r.done, r.open.join(' ')], open: [] });

/** A line that ends the open paragraph and adds nothing to it: a blank, a heading, a table row. */
const breaks = (line: string): boolean => line === '' || HEADING.test(line) || line.startsWith('|');

/** A line added to the open paragraph — or, a list item, the start of a line of its own. */
const added = (r: Reading, line: string): Reading => {
  const item = ITEM.exec(line);
  const at = item === null ? r : closed(r);
  return { ...at, open: [...at.open, line.slice(item?.[0].length ?? 0)] };
};

/** One line of the file read: a fence opens or shuts code, and an indented block with no paragraph open is code. */
const step = (r: Reading, raw: string): Reading => {
  if (FENCE.test(raw)) return { ...closed(r), fenced: !r.fenced };
  if (r.fenced || (r.open.length === 0 && CODE.test(raw))) return r;
  const line = raw.trim();
  return breaks(line) ? closed(r) : added(r, line);
};

/** **The lines a markdown file teaches**: each paragraph and each list item, joined onto one line — one fact a
 *  memory (`ONE_FACT`), and a paragraph is one thing said. A heading names a section, a fence or an indented block
 *  is code, a table is data, and a line of one word is a name, not something taught (`@AGENTS.md` is one CLI's
 *  way of pulling in another file). */
export const taughtLines = (markdown: string): readonly string[] =>
  closed(uncommented(markdown).split('\n').reduce(step, { done: [], open: [], fenced: false }))
    .done.map((line) => line.replace(BOLD_LEAD, '$1'))
    .filter((line) => line.split(/\s+/u).length > 1);

// ── the card, and what came of it ───────────────────────────────────────────────────────────────────────────

/** One line to keep: where it was taught, the file it is kept as coming from, the kind it goes in as, and whether it
 *  is kept for this repo alone (`Taught.here`). */
type Line = { readonly place: string; readonly file: string; readonly text: string; readonly kind: MemoryKind; readonly here: boolean };

/** Every line of everything taught, kinded the way the composer kinds a typed line where its source named no kind.
 *  A line taught twice — your file and a CLI's home often say the same — is one line, kept where it was first found;
 *  **but where your own file says it too, it is yours and holds everywhere** (row 53). Kept for this repo as well, it
 *  would be said twice in this repo's brief once another repo's `/import` kept it from your file. */
const linesOf = (taught: readonly Taught[]): readonly Line[] => {
  const lines = new Map<string, Line>();
  for (const t of taught) {
    for (const text of taughtLines(t.text)) {
      const key = normalise(text).toLowerCase();
      if (lines.get(key)?.here === true && !t.here) lines.delete(key);
      if (!lines.has(key)) lines.set(key, { place: t.place, file: t.file, text, kind: t.kind ?? kindOf(text), here: t.here });
    }
  }
  return [...lines.values()];
};

/** A line as the card shows it; a rule with what it compiles to and what will hold it — read here, written by nothing,
 *  and read again by the curator as it keeps it — so the enforcer is seen before it is installed (P13's read-back). */
const shown = (l: Line): readonly string[] => [`  ${l.kind} · ${l.text}`, ...(l.kind === 'rule' ? readOwnWords(l.text).map((r) => `      → ${r.text} — ${heldBy(r.strength, r.text)}`) : [])];

/** A place as the card heads it, with where its lines will hold — the ack's own words (`rules.ts heldWhere`). Every
 *  line of one place holds in the same place: a file is the repo's or yours, and the notes are the repo's. */
const placeLine = (repo: string, at: Line): string => `${at.place} — kept ${heldWhere(at.here ? basename(repo) : '')}`;

const cardText = (repo: string, lines: readonly Line[], left: readonly string[]): string =>
  [
    `keep what your CLIs were taught for ${basename(repo)} as memory? each line below becomes one:`,
    ...[...new Map(lines.map((l) => [l.place, l])).values()].flatMap((at) => ['', placeLine(repo, at), ...lines.filter((l) => l.place === at.place).flatMap(shown)]),
    '',
    ...left.map((why) => `left out: ${why}`),
    'no file of yours is changed · /forget <id> takes back any line kept',
  ].join('\n');

type Came = { readonly line: Line; readonly result: ReturnType<Curator['propose']> };

/** A kept line in the curator's own ack (R7): a rule's names the enforcer that holds it; any other's is its id, so
 *  the line goes beside it — and what it replaced, since an import's lines are not said one memo each. */
const keptLine = (c: Came, kept: { readonly supersedes: number | null; readonly ack: string }): string =>
  `  ${kept.ack}${c.line.kind === 'rule' ? '' : ` · ${c.line.kind}: ${c.line.text}`}${kept.supersedes === null ? '' : ` (replaces ${memoryRef(kept.supersedes)})`}`;

/** What each segment carries, as a person calls it. */
const CARRIED: Readonly<Record<string, string>> = { rules: 'rules', card: 'project facts', feedback: 'feedback lines', profile: 'lines about you' };

/** **How much of it a brief carries** (row 53): of the imported lines of each capped kind, how many fit, and the cap
 *  where one is reached. An import of sixty notes was said kept whole while ten of them reached no brief. */
const reachLine = (reach: readonly Reach[]): readonly string[] => {
  const each = reach.map((r) => `${String(r.fit)} of ${String(r.imported)} ${CARRIED[r.segment] ?? r.segment}${r.fit < r.imported ? ` (${String(r.cap)}-token cap)` : ''}`);
  const short = reach.some((r) => r.fit < r.imported) ? ' — what you typed goes first' : '';
  return each.length === 0 ? [] : [`in a brief: ${each.join(' · ')}${short}`];
};

const saidOf = (came: readonly Came[], reach: readonly Reach[]): string => {
  const kept = came.flatMap((c) => (c.result.ok && c.result.value.kept ? [keptLine(c, c.result.value)] : []));
  const known = came.flatMap((c) => (c.result.ok && !c.result.value.kept ? [`  already known (${memoryRef(c.result.value.id)}): ${c.line.text}`] : []));
  const refused = came.flatMap((c) => (c.result.ok ? [] : [`  not kept: ${c.line.text} — ${c.result.error}`]));
  const head = `imported what your CLIs were taught: ${String(kept.length)} kept · ${String(known.length)} already known · ${String(refused.length)} not kept — /memory lists them, /forget <id> takes one back`;
  return [head, ...reachLine(reach), ...kept, ...known, ...refused].join('\n');
};

/** `/import`: read, shown on one card, and only on `import` kept — each line with `import:<file>` as its source. */
export const importSaid = async (d: ImportDeps): Promise<string> => {
  if (d.repo === '') return 'this folder is not a git repo — /import reads what your CLIs were taught for a repo; start briefy inside one';
  const found = d.taught();
  const lines = linesOf(found.taught);
  const leftOut = found.left.length === 0 ? '' : ` · left out: ${found.left.join(' · ')}`;
  if (lines.length === 0) return `nothing to import: no instruction file of yours here or in your CLIs’ homes, and no note of theirs for this repo${leftOut}`;
  const consequences = { [IMPORT]: `${plural(lines.length, 'line')} kept as memory`, [NOT_NOW]: 'nothing is kept' };
  const answer = await d.asker.ask(cardText(d.repo, lines, found.left), [IMPORT, NOT_NOW], { kind: 'question', consequences });
  if (answer !== IMPORT) return 'nothing was kept — what you taught stays only where you wrote it';
  const came = lines.map((line) => ({ line, result: proposeLine(d.curator, { text: line.text, kind: line.kind, source: `${IMPORTED}${line.file}`, tags: ['import'], here: line.here }) }));
  return saidOf(came, importedReach(d.store, d.repo));
};
