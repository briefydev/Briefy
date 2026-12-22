// `briefy memory export [file]` / `briefy memory import <file>`: what Briefy keeps for you, carried to another machine as
// one JSONL file and proposed back through the curator there (M15.3). One writer (scale step 4; the owner 2026-10-22:
// "Through the daemon"): an export opens the store for reading alone, and an import is the daemon's to write where one
// runs (`memory.import`); with none running, this process is the only one there, and opens the store as the daemon would.
import { readFile } from 'node:fs/promises';
import { createBus } from '../core/events.js';
import { paths, writeWhole } from '../core/paths.js';
import { err, type Result } from '../core/result.js';
import { exportMemories, importMemories, type Imported } from '../harness/portable.js';
import { openStore } from '../memory/store.js';
import { connect } from '../ui/client.js';
import { z } from 'zod';

const imported = z.object({ kept: z.number(), skipped: z.number(), bad: z.number(), refused: z.array(z.string()) });

/** What an import says, the daemon's or this process's alike. */
const said = (done: Result<Imported, string>): string => done.ok ? [`kept ${String(done.value.kept)} · already here ${String(done.value.skipped)} · not a memory ${String(done.value.bad)}${done.value.refused.length === 0 ? '' : ` · turned away ${String(done.value.refused.length)}`}`, ...done.value.refused.map((r) => `  turned away: ${r}`), ''].join('\n') : `${done.error}\n`;

const exported = async (file: string | undefined): Promise<Result<string, string>> => {
  const store = openStore(paths.db, undefined, { reading: true });
  if (!store.ok) return err(store.error.message);
  const text = exportMemories(store.value);
  store.value.close();
  if (file === undefined) return { ok: true, value: text };
  await writeWhole(file, text);
  return { ok: true, value: `${String(text.split('\n').length - 1)} memories written to ${file}\n` };
};

/** Through the running daemon, else straight into the store no daemon holds. */
const importedFrom = async (file: string): Promise<Result<Imported, string>> => {
  const text = await readFile(file, 'utf8');
  const daemon = await connect(paths.socket);
  if (daemon.ok) {
    const answer = await daemon.value.call('memory.import', { text });
    daemon.value.close();
    const read = answer.ok ? imported.safeParse(answer.value) : null;
    return read?.success === true ? { ok: true, value: read.data } : err(answer.ok ? 'the daemon answered the import with nothing it could read' : answer.error);
  }
  const store = openStore(paths.db);
  if (!store.ok) return err(store.error.message);
  const done = importMemories(store.value, createBus(), text);
  store.value.close();
  return done;
};

/** `verb` and `file` as typed; what to print, and whether it went. */
export const memoryVerb = async (verb: string | undefined, file: string | undefined): Promise<Result<string, string>> => {
  if (verb === 'export') return exported(file);
  if (verb !== 'import' || file === undefined) return err(verb === 'import' ? 'usage: briefy memory import <file>\n' : 'usage: briefy memory export [file] · briefy memory import <file>\n');
  const done = await importedFrom(file);
  return done.ok ? { ok: true, value: said(done) } : err(said(done));
};
