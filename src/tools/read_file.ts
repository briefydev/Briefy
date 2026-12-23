import { access, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { readWindow } from '../core/files.js';
import { fromHome } from '../core/repo.js';
import { z } from 'zod';
import { err, type Result } from '../core/result.js';
import { megabytes } from '../core/words.js';
import { isPdf, PDF_BYTES } from '../providers/pdf.js';
import { isPicture } from '../providers/picture.js';
import { defineTool, toolOk } from './types.js';

const SNIFF_BYTES = 512;
const NUL = 0;

/** A NUL in the first bytes is the same heuristic git and most editors use for "this is not text": almost
 *  every text file lacks one, almost everything else has one early. Cheap enough to run on every read. */
const looksBinary = (buf: Buffer): boolean => buf.subarray(0, SNIFF_BYTES).includes(NUL);

const tooBig = (path: string, bytes: number): string =>
  `${path} is a PDF of ${megabytes(bytes)}, and one of ${megabytes(PDF_BYTES)} at most is shown whole. Read its text, or take out the pages you need, with the shell`;

/** The manager may look, never do: read-only, and never at a worker's own sandbox — a task's files stay behind
 *  the OS jail (M11), unaffected by this. But a person dragging in a screenshot from Downloads is not a model
 *  wandering the filesystem on its own; the two calls for different boundaries, so this one has none beyond
 *  what this OS account can already read (R27, the owner: a developer used to another coding agent won't
 *  accept a boundary here that agent doesn't have). */
export const readFileTool = defineTool({
  name: 'read_file',
  description: 'Read a file by path — inside the repo, or anywhere else on this machine (e.g. where a dropped screenshot or log file actually lives). Up to 2,000 whole lines a call; when there is more, `next` is the line to read from, and `nextChar` the character in it where one line is longer than a call holds (pass it as `from_char`). A PNG, JPEG or PDF is shown to you. Other binary files are refused with a plain reason.',
  schema: z.object({ path: z.string().min(1), from_line: z.number().int().positive().default(1), from_char: z.number().int().nonnegative().default(0).describe('where in the from_line line to start: a nextChar it gave') }),
  permission: 'read',
  cost: 'io',
  handler: async (input, ctx): Promise<Result<Readonly<Record<string, unknown>>, string>> => {
    // A dropped file is mentioned `~/…` (`ui/drop.ts`): home's own, not a folder named `~` here.
    const full = resolve(ctx.cwd, fromHome(input.path, homedir()));
    if (isPicture(full)) { await access(full); return toolOk({ path: input.path, picture: full }); }
    const raw = await readFile(full);
    if (isPdf(raw)) return raw.length > PDF_BYTES ? err(tooBig(input.path, raw.length)) : toolOk({ path: input.path, pdf: full });
    if (looksBinary(raw)) return err(`${input.path} is a binary file — this tool reads text, and cannot describe binary content`);
    return toolOk({ path: input.path, ...readWindow(raw.toString('utf8'), input.from_line, input.from_char) });
  },
});
