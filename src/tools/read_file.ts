import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fromHome } from '../core/repo.js';
import { z } from 'zod';
import { err, type Result } from '../core/result.js';
import { isPicture } from '../providers/picture.js';
import { defineTool, toolOk } from './types.js';

/** A read is as long as the vendor's own read tool lets one be (2,000 lines), and **whole lines only**, at most
 *  `READ_CHARS` of them (task row 95): past either, the reply ends on the last whole line and says where to go on.
 *  It was cut at 6,000 characters with the middle dropped (`filterOutput`), and the reply windows and the draft the
 *  chat was asked about sat in the drop of every read it made of a 67 KB notes file. Inside the plan CLI's cap on a
 *  tool's answer (25,000 tokens), JSON and line numbers included. */
const MAX_LINES = 2000;
const READ_CHARS = 40_000;
const SNIFF_BYTES = 512;
const NUL = 0;

/** A NUL in the first bytes is the same heuristic git and most editors use for "this is not text": almost
 *  every text file lacks one, almost everything else has one early. Cheap enough to run on every read. */
const looksBinary = (buf: Buffer): boolean => buf.subarray(0, SNIFF_BYTES).includes(NUL);

/** The file's lines; a final line break ends the last line, it does not open another. */
const linesOf = (text: string): readonly string[] => {
  const lines = text.split('\n');
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
};

/** `lines` from line `from`, numbered, as many whole ones as fit — one too long to fit alone is clipped, so a read
 *  always moves on. */
const numbered = (lines: readonly string[], from: number): readonly string[] => {
  const out: string[] = [];
  let used = 0;
  for (const [i, line] of lines.slice(from - 1, from - 1 + MAX_LINES).entries()) {
    const said = `${String(from + i)}: ${line}`;
    if (used + said.length > READ_CHARS) {
      if (out.length === 0) out.push(`${said.slice(0, READ_CHARS)}…`);
      break;
    }
    out.push(said);
    used += said.length + 1;
  }
  return out;
};

/** The manager may look, never do: read-only, and never at a worker's own sandbox — a task's files stay behind
 *  the OS jail (M11), unaffected by this. But a person dragging in a screenshot from Downloads is not a model
 *  wandering the filesystem on its own; the two calls for different boundaries, so this one has none beyond
 *  what this OS account can already read (R27, the owner: a developer used to another coding agent won't
 *  accept a boundary here that agent doesn't have). */
export const readFileTool = defineTool({
  name: 'read_file',
  description: 'Read a file by path — inside the repo, or anywhere else on this machine (e.g. where a dropped screenshot or log file actually lives). Up to 2,000 whole lines a call; when there is more, `next` is the line to read from. A PNG or JPEG is shown to you. Other binary files (PDFs, ...) are refused with a plain reason.',
  schema: z.object({ path: z.string().min(1), from_line: z.number().int().positive().default(1) }),
  permission: 'read',
  cost: 'io',
  handler: async (input, ctx): Promise<Result<Readonly<Record<string, unknown>>, string>> => {
    // A dropped file is mentioned `~/…` (`ui/drop.ts`): home's own, not a folder named `~` here.
    const full = resolve(ctx.cwd, fromHome(input.path, homedir()));
    if (isPicture(full)) { await access(full); return toolOk({ path: input.path, picture: full }); }
    const raw = await readFile(full);
    if (looksBinary(raw)) return err(`${input.path} is a binary file (PDF or similar) — this tool reads text, and cannot describe binary content`);
    const lines = linesOf(raw.toString('utf8'));
    const shown = numbered(lines, input.from_line);
    const to = input.from_line + shown.length - 1;
    return toolOk({ path: input.path, lines: lines.length, from: input.from_line, to, text: shown.join('\n'), ...(to < lines.length ? { next: to + 1 } : {}) });
  },
});
