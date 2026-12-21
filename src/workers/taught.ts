// What a person already taught their own CLIs about a repo, read off this machine for `/import` (task row 52): the
// repo's instruction files, theirs in each CLI's home, and the notes a CLI kept for this repo. Read, never written.
// Every place and format here was read out of the installed CLI on 2026-10-03, not out of its docs:
//
//  - Claude Code 2.1.287 — your file is `CLAUDE.md` in its home, `CLAUDE_CONFIG_DIR` else `~/.claude` (`pZ`: "User"
//    is `<home>/CLAUDE.md`, "Local" is `./CLAUDE.local.md`). Its auto-memory for a repo is `<home>/projects/<key>/memory`
//    (`defaultPath`, `lE="memory"`), keyed by the main checkout (`bs`), so a linked worktree shares it.
//  - Codex 0.157.1 — `AGENTS.override.md`, else `AGENTS.md`, in `CODEX_HOME` else `~/.codex` (`codex_home::instructions`).
//    Its own memories hold nothing on this machine — `memories_1.sqlite` has 0 rows and no `memories/` folder exists —
//    so there is no format of theirs to read here, and nothing reads one.
//  - Gemini CLI 0.62.0 — `GEMINI.md` in `.gemini` under `GEMINI_CLI_HOME` else your home (`getGlobalMemoryFilePath`).
//    Its private project memory hangs off a registry (`~/.gemini/projects.json`) this repo is not in, and none exists.
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mainCheckoutOf, underHome } from '../core/repo.js';
import { attempt } from '../core/result.js';
import { claudeHome, codexHome } from '../providers/login-homes.js';
import { plural } from '../core/words.js';
import type { MemoryKind } from '../memory/kinds.js';
import { projectKey } from './claude-memory.js';
import { real } from './jail.js';
import { textIn } from './room-home.js';
import { ownPart, RULES_FILES } from './rules-files.js';

/** One thing taught: an instruction file's own text, whose lines are rules for agents, or a note a CLI kept — its
 *  one-line description, with the kind it was filed under. `place` is where it was read,
 *  as `/import`'s card groups it; `file` is the file itself, which the memory is kept as coming from. `here`: taught
 *  for this repo alone — its own instruction files and the notes a CLI kept for it — where yours in a CLI's home
 *  holds for every repo (task row 53). */
export type Taught = { readonly place: string; readonly file: string; readonly text: string; readonly kind: MemoryKind; readonly here: boolean };

/** A thing taught as read, before it is said whose it is. */
type Read = Omit<Taught, 'here'>;

/** Everything taught here, and what was read and left out: how many, where, and why. */
export type TaughtHere = { readonly taught: readonly Taught[]; readonly left: readonly string[] };

/** Your home and the variables each CLI reads its own from. A test hands throwaway ones. */
type Homes = { readonly home: string; readonly env: Readonly<Record<string, string | undefined>> };

/** The repo's own instruction files: the three Briefy writes under, and your private one beside them. */
const REPO_FILES: readonly string[] = [...RULES_FILES, 'CLAUDE.local.md'];

/** Yours, one per CLI, each the first of its names that holds anything: what that CLI reads first. */
const globalFiles = (h: Homes): readonly (readonly string[])[] => [
  [join(claudeHome(h.env, h.home), 'CLAUDE.md')],
  ['AGENTS.override.md', 'AGENTS.md'].map((name) => join(codexHome(h.env, h.home), name)),
  [join(h.env['GEMINI_CLI_HOME'] ?? h.home, '.gemini', 'GEMINI.md')],
];

const fileTaught = (path: string, h: Homes): Read | null => {
  const text = ownPart(textIn(path) ?? '');
  const file = underHome(path, h.home);
  return text === '' ? null : { place: file, file, text, kind: 'rule' };
};

const firstTaught = (paths: readonly string[], h: Homes): Read | null => {
  for (const path of paths) {
    const taught = fileTaught(path, h);
    if (taught !== null) return taught;
  }
  return null;
};

/** The checkout a repo's notes are kept under: the main one, a linked worktree's too — read with no spawn — by its
 *  real path, which is what the CLI keys a folder by (`claude-memory.ts`). */
const mainCheckout = (repo: string): string => real(mainCheckoutOf(repo));

/** A note's front matter, as the CLI writes it: `name`, a one-line `description`, `metadata.type`. */
const FRONT = /^---\n([\s\S]*?)\n---/u;
const DESCRIPTION = /^description:(.*)$/mu;
const TYPE = /^[ \t]*type:[ \t]*(\S+)/mu;

/** A description's one line, as the notes here hold it. The CLI writes it with bun's `YAML.stringify`, which quotes with
 *  JSON's escapes; but of the 210 here 2 are quoted with their inner quotes bare and 3 plain ones carry a `: ` or a
 *  ` #`, so a YAML parser refuses 4 and cuts 1 short (read 2026-10-03). The CLI's own reader quotes such a value whole
 *  before it parses it, so the whole line is the value here too. */
const unquoted = (raw: string): string => {
  const line = raw.trim();
  if (line.length <= 1 || !line.startsWith('"') || !line.endsWith('"')) return line;
  const parsed = attempt((): unknown => JSON.parse(line));
  return parsed.ok && typeof parsed.value === 'string' ? parsed.value : line.slice(1, -1);
};

/** What each kind of note is kept as (`whn` in the binary: user, feedback, project, reference) — the kind it was filed
 *  under, a feedback note as feedback. A note is the CLI model's one-line summary of what you said, not your own words,
 *  and your-own-words reads a summary's clauses as rules nobody wrote: run over this machine's notes (2026-10-03),
 *  "never run an eval with bare `npx tsx …` — … use scripts/evals.sh" compiled to a jail rule over scripts/evals.sh,
 *  the very file it says to use, and "… merged into dev without asking" to its opposite, "ask me before … merged into
 *  dev". A project note
 *  is the CLI's "ongoing work, deadlines, or decisions" (`Yd`), and is left out: of the 171 here, 158 carry a date in
 *  their name and 140 are lane hand-offs — true the day they were written, "point-in-time observations, not live
 *  state" in the CLI's own words. */
const KEPT_AS: ReadonlyMap<string, MemoryKind> = new Map<string, MemoryKind>([
  ['user', 'user'],
  ['feedback', 'feedback'],
  ['reference', 'reference'],
]);

type Note = { readonly name: string; readonly type: string; readonly text: string };

/** A note, or null for a file that is none: the folder's index, `MEMORY.md`, has no front matter. */
const noteIn = (dir: string, name: string): Note | null => {
  const front = FRONT.exec(textIn(join(dir, name)) ?? '')?.[1];
  return front === undefined ? null : { name, type: TYPE.exec(front)?.[1] ?? '', text: unquoted(DESCRIPTION.exec(front)?.[1] ?? '') };
};

const notesTaught = (root: string, h: Homes): TaughtHere => {
  const dir = join(claudeHome(h.env, h.home), 'projects', projectKey(root), 'memory');
  const names = attempt(() => readdirSync(dir));
  const notes = (names.ok ? names.value : []).filter((name) => name.endsWith('.md')).sort().flatMap((name) => noteIn(dir, name) ?? []);
  const place = underHome(dir, h.home);
  const kept = notes.flatMap((n) => { const kind = KEPT_AS.get(n.type); return kind === undefined ? [] : [{ ...n, kind }]; });
  const project = notes.filter((n) => n.type === 'project').length;
  const blank = kept.filter((n) => n.text === '').length;
  return {
    taught: kept.filter((n) => n.text !== '').map((n) => ({ place, file: `${place}/${n.name}`, text: n.text, kind: n.kind, here: true })),
    left: [...(project === 0 ? [] : [`${plural(project, 'project note')} in ${place} — work in flight, which goes stale`]), ...(blank === 0 ? [] : [`${plural(blank, 'note')} there with no one-line description`])],
  };
};

/** What you taught your CLIs for the repo at `repo`: its files first, then yours, then the notes kept for it. */
export const taughtFor = (repo: string, h: Homes = { home: homedir(), env: process.env }): TaughtHere => {
  const own = REPO_FILES.flatMap((name) => firstTaught([join(repo, name)], h) ?? []).map((t) => ({ ...t, here: true }));
  const yours = globalFiles(h).flatMap((paths) => firstTaught(paths, h) ?? []).map((t) => ({ ...t, here: false }));
  const notes = notesTaught(mainCheckout(repo), h);
  return { taught: [...own, ...yours, ...notes.taught], left: notes.left };
};
