// The daemon keeps the last client picture per folder. It is a preview only: input waits for a live client,
// and a different size, theme, colour depth, or a day-old picture starts from nothing. Kept on the jobs thread (scale
// step 1): checked cell by cell and written there, never on the daemon's loop, and the client sends the picture as one
// string (`frame`), so the loop parses one value, not a hundred thousand cells.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { OWNER_ONLY, paths } from './paths.js';
import { attempt, err, ok, type Result } from './result.js';
import type { Grid } from './cell.js';

const DAY_MS = 86_400_000;
const MAX_COLS = 500;
const MAX_ROWS = 200;
const TEXT_MAX = 100;
const MAX_CELLS = MAX_COLS * MAX_ROWS;
const safeText = z.string().max(TEXT_MAX).regex(/^[^\u0000-\u001f\u007f-\u009f]*$/u);
const colour = z.string().max(TEXT_MAX).regex(/^(?:#[0-9a-f]{6}|[a-zA-Z]*)$/u);
const cell = z.object({ ch: safeText, fg: colour, bg: colour, bold: z.boolean(), italic: z.boolean(), dim: z.boolean(), underline: z.boolean(), inverse: z.boolean(), blink: z.boolean() });
// Links and pictures are omitted: a cached preview never opens a resource or issues image protocol commands.
const picture = z.object({ cols: z.number().int().positive().max(MAX_COLS), rows: z.number().int().positive().max(MAX_ROWS), cells: z.array(cell).max(MAX_CELLS) }).refine((g) => g.cells.length === g.cols * g.rows);
const screenCacheParams = z.object({ folder: z.string().min(1), theme: z.string(), depth: z.enum(['mono', '16', '256', 'truecolor']), grid: picture });
type Snapshot = z.infer<typeof screenCacheParams>;
const saved = screenCacheParams.extend({ at: z.number() });
const directory = (): string => join(paths.home, 'screens');
const folderOf = (folder: string): string => {
  const real = attempt(() => realpathSync(folder));
  return real.ok ? real.value : folder;
};
const fileOf = (folder: string): string => join(directory(), `${createHash('sha256').update(folder).digest('hex')}.json`);

/** The picture as the client sends it — its cells as one JSON string (`frame`), or as the cells themselves (`grid`, a
 *  client from before scale step 1) — read into the shape that is checked. */
const pictureOf = (input: unknown): unknown => {
  if (typeof input !== 'object' || input === null || !('frame' in input) || typeof input.frame !== 'string') return input;
  const { frame, ...rest } = input;
  const grid = attempt((): unknown => JSON.parse(frame));
  return grid.ok ? { ...rest, grid: grid.value } : rest;
};

export const keepScreen = (input: unknown): Result<string, string> => {
  const parsed = screenCacheParams.safeParse(pictureOf(input));
  if (!parsed.success) return err('client.frame needs a bounded screen picture');
  const written = attempt(() => {
    mkdirSync(directory(), { recursive: true, mode: 0o700 });
    const folder = folderOf(parsed.data.folder);
    const file = fileOf(folder);
    const temporary = `${file}.${randomUUID()}.new`;
    writeFileSync(temporary, JSON.stringify({ ...parsed.data, folder, at: Date.now() }), { mode: OWNER_ONLY, flag: 'wx' });
    renameSync(temporary, file);
  });
  return written.ok ? ok('kept') : err(written.error.message);
};

export const lastScreen = (o: Omit<Snapshot, 'grid'> & { readonly cols: number; readonly rows: number }): Grid | null => {
  const folder = folderOf(o.folder);
  const read = attempt(() => saved.parse(JSON.parse(readFileSync(fileOf(folder), 'utf8'))));
  if (!read.ok) return null;
  const s = read.value;
  const age = Date.now() - s.at;
  return age >= 0 && age < DAY_MS && s.folder === folder && s.theme === o.theme && s.depth === o.depth && s.grid.cols === o.cols && s.grid.rows === o.rows ? s.grid : null;
};
