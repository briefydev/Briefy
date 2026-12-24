// `/rename <task> [name]` (task row 66): your name for a worker — Briefy's own, or an agent of yours on any CLI — written
// on its row and said on the bus in the same call, as the crew's removal is (`crew.ts`), so the open client's row, tab
// and board say it now and the next client reads it off the board (R29). Typed alone it changes nothing, as no bare
// command here does: it says the name, or a free one to take (`core/task-name.ts suggestedName`). Its own number, given
// as the name, gives the number back.
import type { EventBus } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { nameOf, nameRefusal, sameName, suggestedName } from '../core/task-name.js';
import type { Store, TaskRow } from '../memory/store.js';
import { asItIs, type Heard } from '../memory/work-origin.js';

type Renaming = { readonly store: Pick<Store, 'tasks' | 'updateTask'>; readonly bus: EventBus; /** Words of anybody's but the person's here go through it (`memory/work-origin.ts heard`). */ readonly heard?: Heard | undefined };

/** What it is called and how to change it — or, with no name, one to take, or how to give it one. */
const shownName = (row: TaskRow): string => {
  if (row.name !== '') return `#${row.id} is ${row.name} · /rename ${row.id} <name> changes it · /rename ${row.id} #${row.id} gives back its number`;
  const suggested = suggestedName(row.brief);
  return suggested === '' ? `#${row.id} has no name · /rename ${row.id} <name> gives it one` : `#${row.id} has no name · /rename ${row.id} ${suggested} would name it`;
};

/** The name on the row and on the bus, one fact written once. */
const written = (d: Renaming, row: TaskRow, name: string, said: string): Result<string, string> => {
  const done = d.store.updateTask(row.id, { name });
  if (!done.ok) return err(done.error.message);
  d.bus.emit({ type: 'task.renamed', taskId: row.id, name });
  return ok(said);
};

/** A name given: refused with the reason, kept where it is already the name, written otherwise. Taken means another row
 *  of this repo's crew goes by it — one that left the crew gives its name up. */
const named = (d: Renaming, rows: readonly TaskRow[], row: TaskRow, said: string): Result<string, string> => {
  const name = nameOf(said);
  const holder = rows.find((r) => r.id !== row.id && r.dismissedAt === 0 && sameName(r.name, name));
  const why = nameRefusal(name, holder === undefined ? null : holder.id);
  if (why !== '') return err(why);
  return name === row.name ? ok(`#${row.id} is already ${name}`) : (d.heard ?? asItIs)(row.id, () => written(d, row, name, `#${row.id} is now ${name}`));
};

/** `words`: the task — its number, which a name of it already is by now (`front-commands.ts byNumber`) — then the name. */
export const renameSaid = (d: Renaming, words: readonly string[]): Result<string, string> => {
  const word = words[0] ?? '';
  const id = word.replace(/^#/u, '');
  const rows = d.store.tasks();
  if (!rows.ok) return err(rows.error.message);
  const row = rows.value.find((r) => r.id === id);
  if (row === undefined) return err(/^\d+$/u.test(id) ? `no task #${id} here` : `no worker here goes by ${word}`);
  const said = words.slice(1).join(' ').trim();
  if (said === '') return ok(shownName(row));
  if (said !== id && said !== `#${id}`) return named(d, rows.value, row, said);
  return row.name === '' ? ok(`#${id} has no name`) : written(d, row, '', `#${id} is #${id} again`);
};
