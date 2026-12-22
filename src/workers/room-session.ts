// **An agent's session, as its own CLI keeps it** (the owner, 2026-12-02: "why do i see turns … in agent mode while
// live activity"): what you sent it, what it said, each tool it ran and how that came back — read off the session file
// its CLI writes in the room's home, for the phone's live view (`task.session`). The same conversation the CLI's own
// screen shows, as data, so a phone draws it as a phone should instead of copying a terminal. Read only; nothing is
// kept. What each CLI writes, read here on 2026-12-02 (Claude Code 2.1, Codex 0.166):
// - Claude Code: `<home>/projects/<folder>/<session>.jsonl`; `user` rows hold your words (a string) or tool results,
//   `assistant` rows its text and `tool_use` blocks, each row with an ISO `timestamp`.
// - Codex: `<home>/sessions/YYYY/MM/DD/rollout-…-<session>.jsonl`; `response_item` rows hold `message`s (user and
//   assistant), `function_call` / `custom_tool_call` and their `…_output`s.
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { paths } from '../core/paths.js';
import { isObject } from '../core/schema.js';
import { targetOf } from './describe.js';
import { wholeWritten } from './jail-written.js';

/** One line of the conversation: `you` sent it, it `said`, it ran a `tool`, a tool's `result` came back. */
type SessionEntry = {
  readonly at: number;
  readonly kind: 'you' | 'said' | 'tool' | 'result';
  readonly text: string;
  /** The tool's name, on a `tool`. */
  readonly tool?: string;
  /** What a `tool` was handed, each text in it cut to `INPUT_CHARS`: the phone reads its command, file and change. */
  readonly input?: unknown;
  /** Pairs a `tool` with its `result`. */
  readonly call?: string;
  /** A `result` that came back as an error. */
  readonly failed?: boolean;
};

/** The part of a session a phone asks for: the entries from the `from`th, and how many there are now (`next`). */
type SessionRead = { readonly entries: readonly SessionEntry[]; readonly from: number; readonly next: number };

/** How long a tool's result is kept: its first lines, enough to see what came back. */
const RESULT_CHARS = 400;
/** How long each text a tool was handed is kept: an edit's change whole, mostly, never a file's whole contents. */
const INPUT_CHARS = 4000;
/** How many entries a first read brings: the newest. */
const FIRST_READ = 200;

const clip = (text: string, chars: number): string => (text.length <= chars ? text : `${text.slice(0, chars)}…`);
/** A tool's input with its long texts cut, as the phone gets it. */
const shortened = (value: unknown): unknown => {
  if (typeof value === 'string') return clip(value, INPUT_CHARS);
  if (Array.isArray(value)) return value.map(shortened);
  return isObject(value) ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shortened(v)])) : value;
};
/** The file a Codex patch changes first (`*** Update File: src/a.ts`), and the patch itself. */
const patchInput = (patch: string): Readonly<Record<string, string>> => {
  const file = /^\*\*\* (?:Update|Add|Delete) File: (.+)$/mu.exec(patch)?.[1] ?? '';
  return { file_path: file, patch: clip(patch, INPUT_CHARS) };
};
const timeOf = (row: Readonly<Record<string, unknown>>): number => {
  const at = typeof row['timestamp'] === 'string' ? Date.parse(row['timestamp']) : NaN;
  return Number.isNaN(at) ? 0 : at;
};
const rowsOf = (text: string): readonly Readonly<Record<string, unknown>>[] =>
  text.split('\n').flatMap((line) => {
    if (line.trim() === '') return [];
    try {
      const row: unknown = JSON.parse(line);
      return isObject(row) ? [row] : [];
    } catch {
      return [];
    }
  });
const textOf = (content: unknown): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.flatMap((b) => (isObject(b) && typeof b['text'] === 'string' ? [b['text']] : [])).join('\n');
};
/** Words the CLI put in your turn itself — its command wrappers, a hook's context — never typed by you. */
const yours = (text: string): boolean => text.trim() !== '' && !text.trimStart().startsWith('<');

/** A message's content blocks, each as the entries it gives. */
const blocksOf = (content: unknown, entries: (block: Record<string, unknown>) => SessionEntry[]): SessionEntry[] =>
  Array.isArray(content) ? content.flatMap((b) => (isObject(b) ? entries(b) : [])) : [];

/** Claude Code's rows, as entries. */
export const claudeEntries = (text: string): readonly SessionEntry[] =>
  rowsOf(text).flatMap((row): SessionEntry[] => {
    const message = row['message'];
    if (!isObject(message) || row['isMeta'] === true) return [];
    const at = timeOf(row);
    const content = message['content'];
    if (row['type'] === 'user') {
      if (typeof content === 'string') return yours(content) ? [{ at, kind: 'you', text: content }] : [];
      return blocksOf(content, (b): SessionEntry[] => {
        if (b['type'] === 'tool_result') {
          const call = typeof b['tool_use_id'] === 'string' ? b['tool_use_id'] : '';
          return [{ at, kind: 'result', text: clip(textOf(b['content']), RESULT_CHARS), call, failed: b['is_error'] === true }];
        }
        return b['type'] === 'text' && typeof b['text'] === 'string' && yours(b['text']) ? [{ at, kind: 'you', text: b['text'] }] : [];
      });
    }
    if (row['type'] !== 'assistant') return [];
    return blocksOf(content, (b): SessionEntry[] => {
      if (b['type'] === 'text' && typeof b['text'] === 'string' && b['text'].trim() !== '') return [{ at, kind: 'said', text: b['text'] }];
      if (b['type'] !== 'tool_use' || typeof b['name'] !== 'string') return [];
      const call = typeof b['id'] === 'string' ? b['id'] : '';
      return [{ at, kind: 'tool', tool: b['name'], text: targetOf(b['input']), input: shortened(b['input']), call }];
    });
  });

/** A Codex call's arguments, read as the object they are written as, or as words. */
const argumentsOf = (raw: unknown): unknown => {
  if (typeof raw !== 'string') return raw;
  try {
    const read: unknown = JSON.parse(raw);
    return read;
  } catch {
    return raw;
  }
};

/** A Codex message: yours, or what it said. */
const codexMessage = (item: Readonly<Record<string, unknown>>, at: number): SessionEntry[] => {
  const said = textOf(item['content']);
  if (item['role'] === 'user') return yours(said) ? [{ at, kind: 'you', text: said }] : [];
  return item['role'] === 'assistant' && said.trim() !== '' ? [{ at, kind: 'said', text: said }] : [];
};

/** A Codex call: its tool and what it touches. */
const codexCall = (item: Readonly<Record<string, unknown>>, at: number, call: string): SessionEntry[] => {
  const input = argumentsOf(item['arguments'] ?? item['input']);
  const tool = typeof item['name'] === 'string' ? item['name'] : 'tool';
  if (typeof input !== 'string') return [{ at, kind: 'tool', tool, text: targetOf(input), input: shortened(input), call }];
  const patch = patchInput(input);
  const text = patch['file_path'] === '' ? clip(input.split('\n')[0] ?? '', RESULT_CHARS) : patch['file_path'] ?? '';
  return [{ at, kind: 'tool', tool, text, input: patch, call }];
};

/** What a Codex call gave back. */
const codexOutput = (item: Readonly<Record<string, unknown>>, at: number, call: string): SessionEntry[] => {
  const output = item['output'];
  const words = typeof output === 'string' ? output : isObject(output) ? textOf(output['content'] ?? output['output']) : '';
  return [{ at, kind: 'result', text: clip(words, RESULT_CHARS), call }];
};

const CODEX_ROWS: Readonly<Record<string, (item: Readonly<Record<string, unknown>>, at: number, call: string) => SessionEntry[]>> = {
  message: codexMessage,
  function_call: codexCall,
  custom_tool_call: codexCall,
  function_call_output: codexOutput,
  custom_tool_call_output: codexOutput,
};

/** Codex's rows, as entries. */
export const codexEntries = (text: string): readonly SessionEntry[] =>
  rowsOf(text).flatMap((row): SessionEntry[] => {
    const item = row['payload'];
    if (row['type'] !== 'response_item' || !isObject(item) || typeof item['type'] !== 'string') return [];
    const read = CODEX_ROWS[item['type']];
    return read === undefined ? [] : read(item, timeOf(row), typeof item['call_id'] === 'string' ? item['call_id'] : '');
  });

const filesUnder = async (dir: string, depth: number): Promise<readonly string[]> => {
  const found = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const each = await Promise.all(
    found.map(async (d): Promise<readonly string[]> => {
      const path = join(dir, d.name);
      if (d.isDirectory()) return depth > 0 ? filesUnder(path, depth - 1) : [];
      return d.isFile() && d.name.endsWith('.jsonl') ? [path] : [];
    }),
  );
  return each.flat();
};

/** Codex's sessions sit under `YYYY/MM/DD`. */
const CODEX_DEPTH = 3;

/** The session file of a room's session and which CLI wrote it, or null where its CLI keeps none here. */
export const sessionFile = async (taskId: string, session: string, home = join(paths.home, 'vendor', `room-${taskId}`)): Promise<{ readonly file: string; readonly codex: boolean } | null> => {
  if (session === '') return null;
  const claude = (await filesUnder(join(home, 'projects'), 1)).find((f) => f.endsWith(`/${session}.jsonl`));
  if (claude !== undefined) return { file: claude, codex: false };
  const codex = (await filesUnder(join(home, 'sessions'), CODEX_DEPTH)).find((f) => f.endsWith(`-${session}.jsonl`));
  return codex === undefined ? null : { file: codex, codex: true };
};

/** The entries last read, by file, read again only once the file has grown or changed: a phone asks each second. */
const read = new Map<string, { readonly size: number; readonly mtime: number; readonly entries: readonly SessionEntry[] }>();

/** A room's session after its `after`th entry, or its newest `FIRST_READ` when nothing was read yet. */
export const sessionRead = async (found: { readonly file: string; readonly codex: boolean }, after?: number): Promise<SessionRead> => {
  const now = await stat(found.file);
  let kept = read.get(found.file);
  if (kept?.size !== now.size || kept.mtime !== now.mtimeMs) {
    const text = String(await wholeWritten(found.file, Infinity));
    kept = { size: now.size, mtime: now.mtimeMs, entries: found.codex ? codexEntries(text) : claudeEntries(text) };
    read.set(found.file, kept);
  }
  const all = kept.entries;
  const from = after === undefined ? Math.max(0, all.length - FIRST_READ) : Math.min(Math.max(0, after), all.length);
  return { entries: all.slice(from), from, next: all.length };
};
