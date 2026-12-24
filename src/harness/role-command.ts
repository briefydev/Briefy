// `/role <role> [model|clear]` (16.5b): one role's model shown, chosen or cleared, answered from state, never from a
// model (R1). Its own file since 2026-11-16, when a pick began to wait for the daemon's one ask of the sign-ins
// (`discovery.ts fitDiscovered`) and `front-commands.ts` had no line left under its cap.
import { err, ok, type Result } from '../core/result.js';
import { asRole, ROLES, type Role } from '../core/roles.js';
import { roleParams } from '../core/rpc.js';
import { AUTO, roleSaid, roleWord } from './choices.js';
import { fitDiscovered } from './discovery.js';
import type { Answer } from './front-commands.js';
import type { Front, FrontOptions } from './front.js';
import { collapseWarning, roleRunsSaid, type RoleRow } from './roles.js';

/** Bare /role reads the effective row, including its fallback, without writing a choice — in the words `/model` says it in. */
const shownRole = (rows: readonly RoleRow[], role: Role): string => {
  const row = rows.find((r) => r.role === role);
  return row === undefined ? `${role}: no model` : roleRunsSaid(row, rows);
};

/** The chat's pick, typed as `/use` or as `/role front`: one reading, one answer, and one wait for the
 *  daemon's ask where the kept list is old or lacks it. */
export const chosenChat = async (front: Pick<Front, 'select'>, said: string): Promise<string> => {
  await fitDiscovered([said]);
  const r = await front.select(said);
  return r.ok ? r.value : r.error;
};

/** Keep the existing selector, parser and persistence; only the slash command requires an explicit clear. A pick waits
 *  for the daemon's one ask where the kept list is old or lacks it (`discovery.ts fitDiscovered`, 2026-11-16), so the
 *  answer reads what its sign-in offers today. It waits on the pick as it will be saved, so a later read of the list
 *  knows that pick was already asked about. */
const chosenRole = async (o: FrontOptions, front: Front, role: Role, said: string): Promise<Answer> => {
  if (said.toLowerCase() === AUTO) return `use /role ${role} clear to clear the saved choice`;
  if (role === 'front' && said !== 'clear') return chosenChat(front, said);
  const model = roleWord(role, said === 'clear' ? '' : said, { now: o.tasks.roles().find((r) => r.role === role) });
  if (!model.ok) return model;
  await fitDiscovered([model.value]);
  await front.chooseRole(role, model.value);
  const rows = o.tasks.roles();
  return [roleSaid(rows.find((r) => r.role === role), role, model.value), collapseWarning(rows)].filter((l) => l !== '').join('\n');
};

/** What a supervisor choice is answered with where own calls are on — typed, or sent over the wire (`role.set`). */
export const NO_SUPERVISOR = 'workers and code rules do this work, so there is no supervisor · your saved choice is unchanged';

/** `/role <role>` shows the row; `/role <role> <model|clear>` chooses or clears it. */
export const roleCommand = (o: FrontOptions, front: Front, rest: readonly string[]): Promise<Answer> | Answer => {
  const role = asRole(rest[0] ?? ''), said = rest.slice(1).join(' ');
  if (role === null) return `no such role: ${rest[0] ?? ''} · ${ROLES.join(' · ')}`;
  if (role === 'supervisor') return NO_SUPERVISOR;
  return said === '' ? shownRole(o.tasks.roles(), role) : chosenRole(o, front, role, said);
};

/** `role.set`: a pick for a role over the wire (16.5) — the picker's candidate id, mapped to the role's own
 *  namespace; '' clears the choice. A phone or a script can send a supervisor pick where the picker shows no such
 *  row: that saved a choice nothing reads, so it is answered as the typed command answers it. */
export const roleSet = (o: { readonly tasks: Pick<FrontOptions['tasks'], 'roles'> }, front: Pick<Front, 'select' | 'chooseRole'>) => async (params: unknown): Promise<Result<unknown, string>> => {
  const p = roleParams.safeParse(params);
  const role = p.success ? asRole(p.data.role) : null;
  if (!p.success || role === null) return err(`role.set needs {role: ${ROLES.join('|')}, id}`);
  if (role === 'front') return front.select(p.data.id);
  if (role === 'supervisor') return err(NO_SUPERVISOR);
  const model = roleWord(role, p.data.id, { now: o.tasks.roles().find((r) => r.role === role) });
  if (!model.ok) return model;
  await front.chooseRole(role, model.value);
  const rows = o.tasks.roles();
  const row = rows.find((r) => r.role === role);
  const warned = collapseWarning(rows);
  // Said in the corner after a pick on the picker, so in the words `/model` says a role in (walk 2, 2026-11-28).
  return ok(`${row === undefined ? `${role} set` : roleRunsSaid(row, rows)}${warned === '' ? '' : ` · ${warned}`}`);
};
