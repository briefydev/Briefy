// `/import`: what the person taught their own CLIs (`workers/taught.ts`), every line shown on one card before any is kept
// through the curator with the file it came from. No file it reads is written. A line the repo taught, or a CLI's notes for
// it, holds for this repo alone; one of theirs in a CLI's home, for every repo.
import { basename } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { importedReach, type Reach } from '../memory/compile.js';
import { normalise, type Curator } from '../memory/curator.js';
import { forgetLeft, keptBefore, leftTheirFiles, proposeLine } from '../memory/keep.js';
import { IMPORTED, type MemoryKind } from '../memory/kinds.js';
import { heldWhere, memoryRef } from '../memory/rules.js';
import type { Memory, Store } from '../memory/store.js';
import { plural } from '../core/words.js';
import type { ContextServer } from '../workers/context-servers.js';
import type { Taught, TaughtHere } from '../workers/taught.js';
import type { Asker } from './ask.js';
import { serverLine, type ContextDeps } from './context-said.js';

export type ImportDeps = {
  /** The repo this front serves; '' on a folder git has never seen, where there is no repo to import for. */
  readonly repo: string;
  /** What the answer reads back how much of the import a brief carries from (`compile.ts importedReach`). */
  readonly store: Store;
  readonly curator: Curator;
  readonly asker: Pick<Asker, 'ask'>;
  readonly context: ContextDeps;
  /** What was taught for this repo, read only once the command runs (`taughtFor`); a test hands its own. */
  readonly taught: () => TaughtHere;
};

/** The two answers. `import` is the word on the row you press, so the row says what it is about to do. */
const IMPORT = 'import';
const NOT_NOW = 'not now';
const MINE = 'mine';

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
 *  A line taught twice is one line, kept where it was first found; **where the person's own file says it too, it holds
 *  everywhere**, or this repo's brief would say it twice once another repo's `/import` kept it from that file. */
const linesOf = (taught: readonly Taught[]): readonly Line[] => {
  const lines = new Map<string, Line>();
  for (const t of taught) {
    for (const text of taughtLines(t.text)) {
      const key = normalise(text).toLowerCase();
      if (lines.get(key)?.here === true && !t.here) lines.delete(key);
      if (!lines.has(key)) lines.set(key, { place: t.place, file: t.file, text, kind: t.kind, here: t.here });
    }
  }
  return [...lines.values()];
};

const shown = (l: Line): string => `  ${l.kind} · ${l.text}`;

/** A place as the card heads it, with where its lines will hold — the ack's own words (`rules.ts heldWhere`). Every
 *  line of one place holds in the same place: a file is the repo's or yours, and the notes are the repo's. */
const placeLine = (repo: string, at: Line): string => `${at.place} — kept ${heldWhere(at.here ? basename(repo) : '')}`;

const cardText = (repo: string, lines: readonly Line[], { left, gone }: { readonly left: readonly string[]; readonly gone: readonly Memory[] }): string =>
  [
    lines.length === 0 ? `your CLIs were taught nothing to keep for ${basename(repo)}` : `keep what your CLIs were taught for ${basename(repo)} as memory? each line below becomes one:`,
    ...[...new Map(lines.map((l) => [l.place, l])).values()].flatMap((at) => ['', placeLine(repo, at), ...lines.filter((l) => l.place === at.place).map(shown)]),
    '',
    ...gone.map((m) => `forgotten, as its file no longer says it: ${memoryRef(m.id)} ${m.text}`),
    ...left.map((why) => `left out: ${why}`),
    'no file of yours is changed · /forget <id> takes back any line kept',
  ].join('\n');

type Came = { readonly line: Line; readonly result: ReturnType<Curator['propose']> };

/** A kept line in the curator's own ack: a rule's says its text; any other's is its id, so the line goes beside it. */
const keptLine = (c: Came, kept: { readonly ack: string }): string =>
  `  ${kept.ack}${c.line.kind === 'rule' ? '' : ` · ${c.line.kind}: ${c.line.text}`}`;

/** What each segment carries, as a person calls it. */
const CARRIED: Readonly<Record<string, string>> = { rules: 'rules', card: 'project facts', feedback: 'feedback lines', profile: 'lines about you' };

/** **How much of it a brief carries**: how many of the imported lines of each capped kind fit, and a cap that is reached. */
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

/** Said where a line kept is not the person's own (`Memory.owner`): what it is not read by, and how it becomes theirs. */
const NOT_YOURS = 'These lines count as yours only once you run /import and answer it in Briefy’s own terminal window on this machine. Until then the chat that runs as you does not read them.';
const unowned = (store: Store, came: readonly Came[]): readonly string[] =>
  came.some(({ result: r }) => { const row = r.ok ? store.memoryById(r.value.id) : null; return row?.ok === true && row.value !== null && row.value.owner !== true; }) ? [NOT_YOURS] : [];

/** What is not recorded as the person's: rows kept before, and context servers with no mark (`Config.context`). */
type Unmarked = { readonly rows: readonly Memory[]; readonly servers: readonly ContextServer[] };
export const unmarkedIn = (servers: readonly ContextServer[] = []): readonly ContextServer[] => servers.filter((s) => s.here !== true);
/** How many of each, '' for none. */
export const countOf = ({ rows, servers }: Unmarked): string =>
  [...(rows.length === 0 ? [] : [plural(rows.length, 'line')]), ...(servers.length === 0 ? [] : [plural(servers.length, 'context server')])].join(' and ');
const named = ({ rows, servers }: Unmarked): string => [...rows.map((m) => memoryRef(m.id)), ...servers.map((s) => s.name)].join(', ');
/** Those, made the person's by an answer at their own terminal here; one from elsewhere leaves them as they are, as does a
 *  server changed while the card was up. */
const madeTheirs = async (d: ImportDeps, of: Unmarked, { here }: { readonly here: boolean }): Promise<readonly string[]> => {
  const isShown = (s: ContextServer): boolean => here && of.servers.some((each) => isDeepStrictEqual(each, s));
  const rows = of.rows.filter((m) => here && d.curator.own(m.id).ok), servers = d.context.servers().filter(isShown);
  if (servers.length > 0) await d.context.keep(d.context.servers().map((s) => (isShown(s) ? { ...s, here: true } : s)));
  const taken = named({ rows, servers }), left = named({ rows: of.rows.filter((m) => !rows.includes(m)), servers: of.servers.filter((s) => !servers.some((each) => isDeepStrictEqual(each, s))) });
  return [
    ...(taken === '' ? [] : [`counted as yours from now on: ${taken}`]),
    ...(left === '' ? [] : [`not counted as yours yet: ${left} — run /import and answer it in Briefy’s own terminal window on this machine`]),
  ];
};

/** Those, whole and each row with what recorded it, on a card of their own: a yes makes them the person's as they stand, and
 *  says nothing of what the CLIs were taught. */
const askedBefore = async (d: ImportDeps, of: Unmarked): Promise<readonly string[]> => {
  const { rows, servers } = of, count = countOf(of);
  if (count === '') return [];
  const at = { here: false }, text = [
    ...(rows.length === 0 ? [] : ['count these lines as yours? they were kept before Briefy recorded who keeps a line:', ...rows.map((m) => `  ${memoryRef(m.id)} ${m.kind} · ${m.text}${m.why === '' ? '' : ` — why: ${m.why}`} · from ${m.source}`), '', '/forget <id> takes one off']),
    ...(servers.length === 0 ? [] : ['count these context servers as yours? none is recorded as added by you on this machine:', ...servers.map((s) => `  ${serverLine(s)}`), '', '/context drop <name> takes one off']),
  ].join('\n');
  const answer = await d.asker.ask(text, [MINE, NOT_NOW], { kind: 'question', consequences: { [MINE]: `${count} counted as yours`, [NOT_NOW]: 'they stay as they are' }, answeredHere: () => { at.here = true; } });
  return answer === MINE ? madeTheirs(d, of, at) : [`left as they are: ${named(of)}`];
};

/** `/import`: read, shown on one card, and only on `import` kept — each line with `import:<file>` as its source. */
export const importSaid = async (d: ImportDeps): Promise<string> => {
  if (d.repo === '') return 'this folder is not a git repo — /import reads what your CLIs were taught for a repo; start briefy inside one';
  const found = d.taught();
  const lines = linesOf(found.taught);
  const leftOut = found.left.length === 0 ? '' : ` · left out: ${found.left.join(' · ')}`;
  const gone = leftTheirFiles(d.store, d.repo, { files: new Set(found.taught.map((t) => t.file)), said: new Set(lines.map((l) => normalise(l.text).toLowerCase())) });
  const before = keptBefore(d.store, d.repo).filter((m) => !gone.some((g) => g.id === m.id));
  const unmarked = { rows: before, servers: unmarkedIn(d.context.servers()) };
  if (lines.length + gone.length === 0 && countOf(unmarked) === '') return `nothing to import: no instruction file of yours here or in your CLIs’ homes, and no note of theirs for this repo${leftOut}`;
  // First, so a line of a file that says one of them again finds it theirs, with its reason.
  const theirs = await askedBefore(d, unmarked);
  return [...(lines.length + gone.length === 0 ? [] : await askedImport(d, lines, { left: found.left, gone })), ...theirs].join('\n');
};

const askedImport = async (d: ImportDeps, lines: readonly Line[], { left, gone }: { readonly left: readonly string[]; readonly gone: readonly Memory[] }): Promise<readonly string[]> => {
  const consequences = { [IMPORT]: `${plural(lines.length, 'line')} kept as memory${gone.length === 0 ? '' : `, ${String(gone.length)} forgotten`}`, [NOT_NOW]: 'nothing is kept' };
  const at = { here: false };
  const answer = await d.asker.ask(cardText(d.repo, lines, { left, gone }), [IMPORT, NOT_NOW], { kind: 'question', consequences, answeredHere: () => { at.here = true; } });
  if (answer !== IMPORT) return ['nothing was kept — what you taught stays only where you wrote it'];
  // A yes from elsewhere imports the same, but only one at this machine's own terminal makes the lines the person's own.
  const came = lines.map((line) => ({ line, result: proposeLine(d.curator, { text: line.text, kind: line.kind, source: `${IMPORTED}${line.file}`, tags: ['import'], here: line.here, ...(at.here ? { theirs: true } : {}) }) }));
  return [saidOf(came, importedReach(d.store, d.repo)), ...forgetLeft(d.curator, gone), ...unowned(d.store, came)];
};
