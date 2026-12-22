// The first CLI's sessions on this machine, read on demand for the installed worker: its transcripts under
// `projects/<folder>/<id>.jsonl`, in your own home and in the private homes Briefy's plan workers run in. Nothing is
// kept and nothing leaves the machine.
import { readdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';
import { z } from 'zod';
import { isObject } from '../core/schema.js';
import type { SessionInfo } from './adapter.js';
import { wholeWritten } from './jail-written.js';

const SUFFIX = '.jsonl';
/** Installed sdk.mjs Tc: long project keys keep 200 encoded characters and a hash suffix. */
const PROJECT_KEY_CHARS = 200;
const sessionId = z.uuid();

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

/** The text of a row's message. */
const saidIn = (row: Row): string => {
  const message = row['message'];
  const content = isObject(message) ? message['content'] : undefined;
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((b) => (isObject(b) && typeof b['text'] === 'string' ? b['text'] : '')).join('') : '';
};

/** A transcript: one of yours wherever it is kept, or one in a worker's home, where what is no file of its CLI's reads as
 *  empty (`jail-written.ts`). */
type Transcript = { readonly id: string; readonly file: string; readonly yours: boolean };
const bytesOf = (t: Transcript): Promise<Buffer | string> =>
  t.yours ? readFile(t.file).catch(absent('')) : wholeWritten(t.file, Infinity).catch((cause: unknown) => (isObject(cause) && 'code' in cause && cause['code'] !== 'ELOOP' ? absent('')(cause) : ''));

/** Lines of a JSON-lines file, parsed; a line that does not parse is skipped. */
const jsonLines = async (t: Transcript): Promise<readonly Row[]> =>
  String(await bytesOf(t)).split('\n').flatMap((line): readonly Row[] => {
    const row = rowOf(line);
    return row === null ? [] : [row];
  });

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** A file or folder that is not there reads as `fallback`; any other read error is the caller's to see. */
const absent = <T>(fallback: T) => (cause: unknown): T => {
  if (isObject(cause) && cause['code'] === 'ENOENT') return fallback;
  throw cause;
};
/** Whether a project folder's encoded name is one of `folders`. */
const selectedFolder = (name: string, folders: ReadonlySet<string>): boolean => [...folders].some((folder) => {
  const key = folder.replace(/[^a-zA-Z0-9]/gu, '-');
  return name === key || (key.length > PROJECT_KEY_CHARS && name.startsWith(`${key.slice(0, PROJECT_KEY_CHARS)}-`));
});

/** A folder's entries by name (locale-independent UTF-16 order), or none. */
const listed = async (dir: string): Promise<readonly string[]> => (await readdir(dir).catch(absent([]))).sort();

/** The transcripts of the selected project folders in one CLI home. */
const transcripts = async (dir: string, folders: ReadonlySet<string>, { yours }: Pick<Transcript, 'yours'>): Promise<readonly Transcript[]> => {
  const projects = join(dir, 'projects');
  const selected = (await listed(projects)).filter((name) => selectedFolder(name, folders));
  const named = await Promise.all(selected.map(async (f) => (await listed(join(projects, f))).filter((n) => n.endsWith(SUFFIX)).map((n) => ({ id: n.slice(0, -SUFFIX.length), file: join(projects, f, n), yours }))));
  return named.flat();
};

const lastText = (rows: readonly Row[], key: string): string => text(rows.findLast((row) => text(row[key]) !== '')?.[key]);
const sessionSummary = (rows: readonly Row[]): string => {
  const first = rows.find((row) => row['type'] === 'user' && saidIn(row).trim() !== '');
  return lastText(rows, 'customTitle') || lastText(rows, 'lastPrompt') || lastText(rows, 'summary') || (first === undefined ? '' : saidIn(first).trim());
};

const sessionIn = async (t: Transcript, folders: ReadonlySet<string>): Promise<SessionInfo | null> => {
  const { id, file } = t;
  if (!sessionId.safeParse(id).success) return null;
  const read = await Promise.all([jsonLines(t), stat(file)]).catch(absent(null));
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
  const workers = workerRoot === undefined ? [] : (await listed(workerRoot)).filter((name) => name.startsWith('claude-code-') && !name.startsWith('claude-code-key-')).map((name) => join(workerRoot, name));
  const files = (await Promise.all([home, ...workers].map((dir) => transcripts(dir, folders, { yours: dir === home })))).flat();
  const rows = await Promise.all(files.map((t) => sessionIn(t, folders)));
  const latest = new Map<string, SessionInfo>();
  for (const row of rows.filter((row) => row !== null)) {
    const previous = latest.get(row.id);
    if (previous === undefined || row.at > previous.at) latest.set(row.id, row);
  }
  return [...latest.values()].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
};
