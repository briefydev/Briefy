// **Every process of an open session stopped, and seen to be gone.** The table is read again after each signal: what it
// still holds is signalled again, and an end that cannot be seen is an error, never a success.
import { attempt, err, ok, type Result } from '../core/result.js';
import { graceOf, groupsOf, sameStart, type Held, type Sweeper } from './owned.js';

/** Asked once, killed, and twice more for what started meanwhile. */
const ROUNDS = 4;
/** The program alone: what follows it may be an argument that holds a secret. */
const programOf = ({ name }: Held): string => name.split(' ')[0]?.replace(/^-/u, '') ?? name;
/** One process in two tables. Read slowly, a table gives it another start, so its mark says it too, or its name where it carries none. */
const same = (p: Held, q: Held): boolean => sameStart(p, q) || (p.pid === q.pid && p.mark === q.mark && (p.mark !== null || p.name === q.name));

/** Each marked process, and what runs under one where the system withholds the environment. A process that is read and carries no
 *  mark ends the walk: what runs under it may be another task's. */
const treeOf = (table: readonly Held[], mark: string): readonly Held[] => {
  const found = new Set(table.filter((p) => p.mark === mark));
  for (const above of found) for (const p of table) if (p.ppid === above.pid && p.unread === true) found.add(p);
  return [...found];
};
/** The session's processes in `table`: its tree and their groups. `known`: those found before, which a lost mark or parent does not hide. */
export const rowsOf = (table: readonly Held[], mark: string, { self, known }: { readonly self: number; readonly known: readonly Held[] }): readonly Held[] => {
  const picked = [...treeOf(table, mark), ...table.filter((p) => known.some((k) => same(k, p)))];
  const all = new Set([...picked, ...groupsOf(picked, table, self, (leader) => leader.unread === true).flat()]);
  return [...all].filter((p) => p.pid !== self);
};
/** A signal to each group whole, then to each process no group reached. One that has just ended is no failure. */
const signal = (rows: readonly Held[], table: readonly Held[], m: Sweeper, name: NodeJS.Signals): readonly string[] => {
  const failures: string[] = [], reached = new Set<Held>();
  const send = (pid: number, failed: (code: unknown, why: string) => void): boolean => {
    const sent = attempt(() => { m.kill(pid, name); }), code = sent.ok ? '' : 'code' in sent.error ? sent.error.code : undefined;
    if (!sent.ok && code !== 'ESRCH') failed(code, sent.error.message);
    return sent.ok;
  };
  for (const members of groupsOf(rows, table, m.self)) {
    const pgid = members[0]?.pgid;
    // A group that could not be reached is tried again below, process by process.
    if (pgid !== undefined && members.every((p) => rows.includes(p)) && send(-pgid, () => undefined)) for (const p of members) reached.add(p);
  }
  for (const p of rows) if (!reached.has(p)) send(p.pid, (code, why) => { failures.push(code === 'EPERM' ? `Briefy may not signal ${programOf(p)}, so you have to stop it` : why); });
  return failures;
};

/** Each process of the session that carries `mark` asked to stop, once, then killed where it runs on after the grace: the programs
 *  stopped, one for each process. An error where the table cannot be read, or some still run after the last look. */
export const endSession = async (mark: string, m: Sweeper): Promise<Result<readonly string[], string>> => {
  const asked: Held[] = [];
  let failures: readonly string[] = [];
  for (let round = 0; ; round += 1) {
    const table = await m.table();
    if (!table.ok) return table;
    const rows = rowsOf(table.value, mark, { self: m.self, known: asked });
    if (rows.length === 0) return ok([...new Map(asked.map((p) => [p.pid, programOf(p)])).values()]);
    if (round === ROUNDS) return err([`${[...new Set(rows.map(programOf))].join(', ')} would not stop`, ...new Set(failures)].join('; '));
    const again = rows.filter((p) => asked.some((k) => same(k, p))), fresh = rows.filter((p) => !again.includes(p));
    failures = [...signal(again, table.value, m, 'SIGKILL'), ...signal(fresh, table.value, m, 'SIGTERM')];
    asked.push(...fresh);
    await graceOf(m, rows.map((p) => p.pid));
  }
};
