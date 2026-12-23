import { commandChoices, type CommandChoice } from '../core/command-options.js';
import { roomClisResult } from '../core/rpc.js';
import { err, ok, type Result } from '../core/result.js';
import type { ChoiceSource, CommandField, CommandForm } from '../ui/command-form.js';
import { openRoom } from '../ui/tree.js';
import type { Session } from './session.js';

type Listed = Result<readonly CommandChoice[], string>;
const TASK_SOURCES: ReadonlySet<ChoiceSource> = new Set(['task', 'room', 'queued', 'ready']);
/** The tasks a task field of this kind lists: every task, the agents you drive (`room`), the queued ones, or the
 *  finished ones waiting to merge (`ready`). An agent is one open now (`openRoom`), as its tab and its keys read it and
 *  as the daemon holds it (`rooms-api.ts reopens`): one merged or closed is an agent no longer (walk 8: `/undo` on a
 *  merged agent's tab chose it, and the daemon answered `#17 is not an agent here`). */
export const taskChoices = (s: Session, source: ChoiceSource): readonly CommandChoice[] =>
  Object.values(s.state().tree.tasks).filter((t) => !t.dismissed && (source !== 'room' || openRoom(t)) && (source !== 'queued' || t.state === 'queued') && (source !== 'ready' || t.state === 'done'))
    .map((t) => ({ value: t.taskId, label: `#${t.taskId} · ${t.name || t.brief}`, description: `${t.state} · ${t.branch}${t.landsOn ? ` → ${t.landsOn}` : ''}` }));
const localChoices = (s: Session, source: ChoiceSource): readonly CommandChoice[] | null => {
  if (TASK_SOURCES.has(source)) return taskChoices(s, source);
  if (source === 'repo') return s.repos().map((r) => ({ value: r.name, label: r.name, description: `${r.branch} · ${r.repo}${r.attached ? ' · here' : ''}` }));
  return frontChoices(s, source);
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
export const choicesForField = async (s: Session, field: CommandField, form: CommandForm): Promise<Listed> => {
  if (field.choices !== undefined) return ok(field.choices);
  const source = field.source;
  if (source === undefined) return ok([]);
  const local = localChoices(s, source);
  if (local !== null) return ok(local);
  if (source === 'cli') return cliChoices(s);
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
