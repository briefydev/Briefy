// **Your own past at your own agents** (task row 87): every turn you came back to, how it had ended, and the line you
// typed next — read off each CLI's own files on this machine, in the sessions its own history says you typed in — so a
// when-rule's card can say whether the rule would have fired, and whether you typed its words then
// (`harness/when-preview.ts`). Read and counted on your word; nothing is kept and nothing leaves the machine.
//
// What each CLI's files say, read here on 2026-10-07 (Claude Code 2.1.292, Codex 0.160.0):
// - Claude Code: `history.jsonl` rows {display, timestamp ms, sessionId}; the session at `projects/<folder>/<id>.jsonl`;
//   an API error an assistant row `"isApiErrorMessage":true`, its kind in `error` — `rate_limit` in the CLI's usage words
//   is its quota, read as a room reads it (`ROOM_REFUSAL`) and never a failed turn; an interrupt a row "[Request
//   interrupted by user…]". Of 436 typed sessions (2.0 GB): 27 server errors, 24 usage limits, 4 sign-in errors.
// - Codex: `history.jsonl` rows {session_id, ts s, text}; the session at `sessions/YYYY/MM/DD/rollout-…-<id>.jsonl`; a
//   turn you interrupted `"type":"turn_aborted"`. No API error was written in any of its 29,861 session files here, so
//   none is read: its turns are done or interrupted.
//
// A room's home is its CLI's home (`room-home.ts`), so the rooms Briefy ran are read the same way, from
// `$BRIEFY_HOME/vendor/room-<id>`.
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';
import { z } from 'zod';
import { isObject } from '../core/schema.js';
import { claudeHome, codexHome, type Env } from '../providers/login-homes.js';
import type { AdapterId, SessionInfo } from './adapter.js';
import { ROOM_REFUSAL } from './claude-room.js';
import { refusedIn } from './room-refusal.js';

type PastEnd = 'done' | 'failed' | 'interrupted';
/** A turn you came back to: its CLI, how it had ended, the line you typed next, and when — and, where asked for, the
 *  agent's words before that line (task row 96: what the guess at your next line is replayed against). */
export type PastTurn = { readonly cli: AdapterId; readonly how: PastEnd; readonly next: string; readonly at: number; readonly said?: string };
/** A CLI's home to read, and the CLI that keeps it. */
export type PastHome = { readonly cli: AdapterId; readonly dir: string };

type Prompt = { readonly at: number; readonly text: string };
type Mark = { readonly at: number; readonly how: Exclude<PastEnd, 'done'> };
/** A piece of the agent's answer, and when it was written. */
type Words = { readonly at: number; readonly text: string };
type FileSelection = { readonly folders: ReadonlySet<string>; readonly strict: boolean };
type Reader = { readonly prompts: (dir: string, since: number) => Promise<ReadonlyMap<string, readonly Prompt[]>>; readonly files: (dir: string, ids: ReadonlySet<string> | null, selection?: FileSelection) => Promise<ReadonlyMap<string, string>>; readonly marks: (data: Buffer) => readonly Mark[]; readonly words: (data: Buffer) => readonly Words[] };

const MS_PER_S = 1000;
const ID_CHARS = 36;
const SUFFIX = '.jsonl';
/** Installed sdk.mjs Tc: long project keys keep 200 encoded characters and a hash suffix. */
const PROJECT_KEY_CHARS = 200;
const sessionId = z.uuid();

/** How much of the agent's words before a line is kept: the end, which is what the line answers. */
const SAID_CHARS = 2500;

/** Every prompt after a session's first, with how the turn before it ended: the last error or interrupt since the
 *  prompt before, or a turn that ended as turns do — and, where words are given, the agent's words since then. */
export const turnsOf = (cli: AdapterId, prompts: readonly Prompt[], marks: readonly Mark[], words?: readonly Words[]): readonly PastTurn[] => {
  const sorted = [...prompts].sort((a, b) => a.at - b.at);
  return sorted.slice(1).map((p, i) => {
    const before = sorted[i]?.at ?? 0;
    const last = marks.filter((m) => m.at > before && m.at < p.at).sort((a, b) => a.at - b.at).at(-1);
    const turn: PastTurn = { cli, how: last?.how ?? 'done', next: p.text, at: p.at };
    if (words === undefined) return turn;
    return { ...turn, said: words.filter((w) => w.at > before && w.at < p.at).map((w) => w.text).join('\n\n').slice(-SAID_CHARS) };
  });
};

type Row = Readonly<Record<string, unknown>>;

/** One JSON line as an object, or null where it is not one. */
const rowOf = (line: string): Row | null => {
  try {
    const parsed: unknown = JSON.parse(line);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/** Each line of a file that holds `needle`, parsed — only those lines, so a 2 GB past is searched rather than read. */
const rowsWith = (data: Buffer, needle: string): readonly Row[] => {
  const rows: Row[] = [];
  for (let at = data.indexOf(needle); at !== -1; at = data.indexOf(needle, at + needle.length)) {
    const end = data.indexOf('\n', at);
    const row = rowOf(data.subarray(data.lastIndexOf('\n', at) + 1, end === -1 ? data.length : end).toString('utf8'));
    if (row !== null) rows.push(row);
  }
  return rows;
};

const timeOf = (row: Row): number => (typeof row['timestamp'] === 'string' ? Date.parse(row['timestamp']) : Number.NaN);

/** An API error's own words: the text of its message. */
const saidIn = (row: Row): string => {
  const message = row['message'];
  const content = isObject(message) ? message['content'] : undefined;
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((b) => (isObject(b) && typeof b['text'] === 'string' ? b['text'] : '')).join('') : '';
};

/** An API error that was not the CLI's quota: the quota is the room's hand-over, never a failed turn. */
const failedNotRefused = (row: Row): boolean =>
  refusedIn(ROOM_REFUSAL, { hook_event_name: 'StopFailure', transcript_path: '', error: row['error'], error_details: '', last_assistant_message: saidIn(row) }) === null;

/** Lines of a JSON-lines file, parsed; a line that does not parse is skipped. */
const jsonLines = async (file: string, o: { readonly strict?: boolean } = {}): Promise<readonly Row[]> =>
  (await readFile(file, 'utf8').catch(absent('', o))).split('\n').flatMap((line): readonly Row[] => {
    const row = rowOf(line);
    return row === null ? [] : [row];
  });

/** The prompts a history file lists since `since`, by session. */
const promptsBy = async (file: string, read: (row: Row) => (Prompt & { readonly id: string }) | null, since: number): Promise<ReadonlyMap<string, readonly Prompt[]>> => {
  const by = new Map<string, Prompt[]>();
  for (const p of (await jsonLines(file)).map(read)) if (p !== null && p.at >= since && p.text !== '') by.set(p.id, [...(by.get(p.id) ?? []), { at: p.at, text: p.text }]);
  return by;
};

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Existing history readers tolerate absent files; an explicit session listing also surfaces real read errors. */
const absent = <T>(fallback: T, o: { readonly strict?: boolean } = {}) => (cause: unknown): T => {
  if (o.strict === true && !(isObject(cause) && cause['code'] === 'ENOENT')) throw cause;
  return fallback;
};
const selectedFolder = (name: string, selection: FileSelection | undefined): boolean => selection === undefined || [...selection.folders].some((folder) => {
  const key = folder.replace(/[^a-zA-Z0-9]/gu, '-');
  return name === key || (key.length > PROJECT_KEY_CHARS && name.startsWith(`${key.slice(0, PROJECT_KEY_CHARS)}-`));
});

const FIRST_CLI: Reader = {
  prompts: (dir, since) =>
    promptsBy(join(dir, 'history.jsonl'), (r) => (typeof r['timestamp'] === 'number' ? { id: text(r['sessionId']), at: r['timestamp'], text: text(r['display']) } : null), since),
  files: async (dir, ids, selection) => {
    const projects = join(dir, 'projects');
    const folders = (await listed(projects, selection)).filter((name) => selectedFolder(name, selection));
    const named = await Promise.all(folders.map(async (f) => (await listed(join(projects, f), selection)).filter((n) => n.endsWith(SUFFIX)).map((n) => [n.slice(0, -SUFFIX.length), join(projects, f, n)] as const)));
    return new Map(named.flat().filter(([id]) => ids === null || ids.has(id)));
  },
  marks: (data) => [
    ...rowsWith(data, '"isApiErrorMessage":true').filter(failedNotRefused).map((r): Mark => ({ at: timeOf(r), how: 'failed' })),
    ...rowsWith(data, '[Request interrupted by user').map((r): Mark => ({ at: timeOf(r), how: 'interrupted' })),
  ],
  // Its answers are its rows of type assistant, the main thread's only: a sub-agent's words were never on your screen.
  words: (data) => rowsWith(data, '"type":"assistant"').filter((r) => r['type'] === 'assistant' && r['isSidechain'] !== true && r['isApiErrorMessage'] !== true).map((r) => ({ at: timeOf(r), text: saidIn(r).trim() })).filter((w) => w.text !== ''),
};

/** A folder's entries by name (locale-independent UTF-16 order), or none. */
const listed = async (dir: string, o: { readonly strict?: boolean } = {}): Promise<readonly string[]> => (await readdir(dir).catch(absent([], o))).sort();

/** The paths `depth` folders down — the other CLI's sessions sit at year/month/day/file. */
const under = async (dir: string, depth: number): Promise<readonly string[]> =>
  depth === 0 ? [dir] : (await Promise.all((await listed(dir)).map(async (n) => under(join(dir, n), depth - 1)))).flat();
const SESSION_DEPTH = 4;

const OTHER_CLI: Reader = {
  prompts: (dir, since) =>
    promptsBy(join(dir, 'history.jsonl'), (r) => (typeof r['ts'] === 'number' ? { id: text(r['session_id']), at: r['ts'] * MS_PER_S, text: text(r['text']) } : null), since),
  files: async (dir, ids) => {
    const files = await under(join(dir, 'sessions'), SESSION_DEPTH);
    return new Map(files.flatMap((f) => (f.endsWith(SUFFIX) ? [[f.slice(-SUFFIX.length - ID_CHARS, -SUFFIX.length), f] as const] : [])).filter(([id]) => ids === null || ids.has(id)));
  },
  marks: (data) => rowsWith(data, '"type":"turn_aborted"').map((r): Mark => ({ at: timeOf(r), how: 'interrupted' })),
  // Its answers are the assistant's messages among the response items, their text in `output_text` blocks.
  words: (data) => rowsWith(data, '"role":"assistant"').map((r) => ({ at: timeOf(r), text: isObject(r['payload']) && r['payload']['role'] === 'assistant' ? saidIn({ message: r['payload'] }).trim() : '' })).filter((w) => w.text !== ''),
};

const READERS: Partial<Record<AdapterId, Reader>> = { 'claude-code': FIRST_CLI, codex: OTHER_CLI };

const lastText = (rows: readonly Row[], key: string): string => text(rows.findLast((row) => text(row[key]) !== '')?.[key]);
const sessionSummary = (rows: readonly Row[]): string => {
  const first = rows.find((row) => row['type'] === 'user' && saidIn(row).trim() !== '');
  return lastText(rows, 'customTitle') || lastText(rows, 'lastPrompt') || lastText(rows, 'summary') || (first === undefined ? '' : saidIn(first).trim());
};

const sessionIn = async (id: string, file: string, folders: ReadonlySet<string>): Promise<SessionInfo | null> => {
  if (!sessionId.safeParse(id).success) return null;
  const read = await Promise.all([jsonLines(file, { strict: true }), stat(file)]).catch(absent(null, { strict: true }));
  if (read === null) return null;
  const [rows, info] = read;
  const main = rows.filter((row) => row['isSidechain'] !== true);
  const cwd = lastText(main, 'cwd');
  // Encoded folder names can collide. A transcript's own cwd is the authority where it has one.
  if (cwd !== '' && !folders.has(normalize(cwd))) return null;
  const summary = sessionSummary(main);
  return summary === '' ? null : { id, summary, at: Math.trunc(info.mtimeMs) };
};

/** On demand only: project/worktree transcripts, optionally including Briefy's private plan-worker homes; no CLI or poll. */
export const claudeSessions = async (home: string, dirs: readonly string[], o: { readonly workers?: string } = {}): Promise<readonly SessionInfo[]> => {
  const workerRoot = o.workers;
  const roots = [home, ...(workerRoot === undefined ? [] : [workerRoot])];
  if ([...roots, ...dirs].some((dir) => !isAbsolute(dir))) throw new Error('Session transcripts need an absolute home and project folders.');
  if (dirs.length === 0) return [];
  const folders = new Set(dirs.map((dir) => normalize(dir)));
  const workers = workerRoot === undefined ? [] : (await listed(workerRoot, { strict: true })).filter((name) => name.startsWith('claude-code-') && !name.startsWith('claude-code-key-')).map((name) => join(workerRoot, name));
  const files = (await Promise.all([home, ...workers].map((dir) => FIRST_CLI.files(dir, null, { folders, strict: true })))).flatMap((found) => [...found]);
  const rows = await Promise.all(files.map(([id, file]) => sessionIn(id, file, folders)));
  const latest = new Map<string, SessionInfo>();
  for (const row of rows.filter((row) => row !== null)) {
    const previous = latest.get(row.id);
    if (previous === undefined || row.at > previous.at) latest.set(row.id, row);
  }
  return [...latest.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
};

/** The homes to read: yours of the two CLIs whose files are read here, and the rooms Briefy ran on either. */
export const pastHomes = async (env: Env, briefyHome: string): Promise<readonly PastHome[]> => {
  const vendor = join(briefyHome, 'vendor');
  const rooms = (await listed(vendor)).filter((n) => n.startsWith('room-')).map((n) => join(vendor, n));
  const roomOf = (dir: string): readonly PastHome[] => (existsSync(join(dir, 'projects')) ? [{ cli: 'claude-code', dir }] : existsSync(join(dir, 'sessions')) ? [{ cli: 'codex', dir }] : []);
  return [{ cli: 'claude-code', dir: claudeHome(env) }, { cli: 'codex', dir: codexHome(env) }, ...rooms.flatMap(roomOf)];
};

/** One home's turns since `since`, one session file at a time — with the agent's words before each where `said` asks. */
const homeTurns = async (home: PastHome, since: number, o: { readonly said: boolean }): Promise<readonly PastTurn[]> => {
  const reader = READERS[home.cli];
  if (reader === undefined) return [];
  const prompts = await reader.prompts(home.dir, since);
  const files = await reader.files(home.dir, new Set(prompts.keys()));
  const turns: PastTurn[] = [];
  for (const [id, file] of files) {
    const data = await readFile(file).catch(() => null);
    if (data !== null) turns.push(...turnsOf(home.cli, prompts.get(id) ?? [], reader.marks(data), o.said ? reader.words(data) : undefined));
  }
  return turns;
};

/** Every turn you came back to since `since`, in every home given, and the CLIs whose files were there to read. `said`:
 *  each with the agent's words before it — every answer parsed, so only where they are wanted. */
export const pastTurns = async (homes: readonly PastHome[], since: number, o?: { readonly said?: boolean }): Promise<{ readonly turns: readonly PastTurn[]; readonly read: readonly AdapterId[] }> => {
  const turns: PastTurn[] = [];
  for (const home of homes) turns.push(...(await homeTurns(home, since, { said: o?.said === true })));
  return { turns, read: [...new Set(turns.map((t) => t.cli))] };
};
