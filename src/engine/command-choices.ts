import { commandChoices, type CommandChoice } from '../core/command-options.js';
import { roomClisResult } from '../core/rpc.js';
import { err, ok, type Result } from '../core/result.js';
import type { ChoiceSource, CommandField, CommandForm } from '../ui/command-form.js';
import { openRoom } from '../ui/tree.js';
import { noneOffered, offers } from '../core/task-takes.js';
import type { Session } from './session.js';
import { z } from 'zod';
import { checksAgain } from '../core/goal-recheck.js';

type Listed = Result<readonly CommandChoice[], string>;
const TASK_SOURCES: ReadonlySet<ChoiceSource> = new Set(['task', 'room', 'queued', 'ready']);
/** The tasks a task field of this kind lists: every task, the agents you drive (`room`), the queued ones, or the
 *  finished ones waiting to merge (`ready`). An agent is one open now (`openRoom`), as its tab and its keys read it and
 *  as the daemon holds it (`rooms-api.ts reopens`): one merged or closed is an agent no longer (walk 8: `/undo` on a
 *  merged agent's tab chose it, and the daemon answered `#17 is not an agent here`). */
export const taskChoices = (s: Session, source: ChoiceSource, command = ''): readonly CommandChoice[] =>
  Object.values(s.state().tree.tasks).filter((t) => !t.dismissed && (source !== 'room' || openRoom(t)) && (source !== 'queued' || t.row === 'queued') && (source !== 'ready' || t.row === 'done') && offers(command, t))
    .map((t) => ({ value: t.taskId, label: `#${t.taskId} · ${t.name || t.brief}`, description: `${t.state} · ${t.branch}${t.landsOn ? ` → ${t.landsOn}` : ''}` }));
const localChoices = (s: Session, source: ChoiceSource, command: string): Listed | null => {
  if (TASK_SOURCES.has(source)) {
    const listed = taskChoices(s, source, command), none = listed.length === 0 ? noneOffered(command) : null;
    return none === null ? ok(listed) : err(none);
  }
  if (source === 'repo') return ok(s.repos().map((r) => ({ value: r.name, label: r.name, description: `${r.branch} · ${r.repo}${r.attached ? ' · here' : ''}` })));
  const front = frontChoices(s, source);
  return front === null ? null : ok(front);
};
const frontChoices = (s: Session, source: ChoiceSource): readonly CommandChoice[] | null => {
  const st = s.state();
  if (source === 'model') return workerChoices(s);
  if (source === 'vendor') return (st.extra.fronts?.keys ?? []).map((k) => ({ value: k.vendor, label: k.name, description: `${k.state}${k.source === '' ? '' : ` · ${k.source}`}` }));
  return null;
};
const workerChoices = (s: Session): readonly CommandChoice[] => {
  const faces = s.state().extra.fronts?.workers ?? [];
  return s.state().attached.adapters.map((id) => {
    const face = faces.find((f) => f.id === id);
    return { value: id, label: face?.name ?? id, description: face?.paid ?? 'billing not reported' };
  });
};
const cliState = (c: ReturnType<typeof roomClisResult.parse>[number]): string => {
  const unavailable = c.unavailable ?? '';
  if (unavailable !== '') return unavailable;
  const asks = c.asks ?? '';
  return asks || (c.login === 'key' ? 'API key' : 'Own sign-in');
};
const cliChoices = async (s: Session): Promise<Listed> => {
  const result = await s.props.client.call('room.clis');
  if (!result.ok) return result;
  const parsed = roomClisResult.safeParse(result.value);
  return parsed.success ? ok(parsed.data.map((c) => ({ value: c.id, label: c.name ?? c.id, description: cliState(c) }))) : err('The daemon returned an unreadable CLI list.');
};
const goalRows = z.array(z.object({ id: z.string(), line: z.string(), state: z.string(), summary: z.string() }));
/** This project's planned work that `/recheck` runs again (`core/goal-recheck.ts`), as the daemon lists its goals. */
const goalChoices = async (s: Session): Promise<Listed> => {
  const result = await s.props.client.call('goals.list');
  if (!result.ok) return result;
  const parsed = goalRows.safeParse(result.value);
  if (!parsed.success) return err('The daemon returned an unreadable list of planned work.');
  const listed = parsed.data.filter(checksAgain).map((g) => ({ value: g.id, label: `${g.id} · ${g.line}`, description: g.state }));
  return listed.length === 0 ? err('No planned work here failed, so there is nothing to check again.') : ok(listed);
};
export const choicesForField = async (s: Session, field: CommandField, form: CommandForm): Promise<Listed> => {
  if (field.choices !== undefined) return ok(field.choices);
  const source = field.source;
  if (source === undefined) return ok([]);
  const local = localChoices(s, source, form.spec.name);
  if (local !== null) return local;
  if (source === 'cli') return cliChoices(s);
  if (source === 'goal') return goalChoices(s);
  return remoteChoices(s, source, form);
};
/** What a list needs chosen before it can be read. */
const asksFirst = (source: ChoiceSource, form: CommandForm): string | null => {
  if ((source === 'turn' || source === 'finding') && !form.values['task']) return 'Choose the task first.';
  return source === 'chat' && !form.values['cli'] ? 'Choose the CLI first.' : null;
};
const remoteChoices = async (s: Session, source: ChoiceSource, form: CommandForm): Promise<Listed> => {
  const first = asksFirst(source, form);
  if (first !== null) return err(first);
  const result = await s.props.client.call('command.options', { source, cli: form.values['cli'] ?? '', taskId: form.values['task'] ?? '', url: form.values['url'] ?? '' });
  if (!result.ok) return result;
  const parsed = commandChoices.safeParse(result.value);
  return parsed.success ? ok(parsed.data) : err('The daemon returned an unreadable list of choices.');
};
