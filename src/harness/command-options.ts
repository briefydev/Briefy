import { commandOptionsParams, schedulePreviewParams, type CommandChoice } from '../core/command-options.js';
import { readConfig } from '../core/config.js';
import { paths } from '../core/paths.js'; import { placeOf } from '../core/hunks.js';
import { err, ok, type Result } from '../core/result.js';
import { listMemories } from '../memory/view.js';
import { memoryRef } from '../memory/rules.js';
import type { Booted } from './booted.js';
import { schedulePreview } from './every.js';
import { findingsOf } from './findings.js';
import { LINEAR_DOOR } from './linear.js';
import { whoIs } from '../clients/linear.js';
import { taking, type Handler } from './taking.js';
import { replayChoices } from '../browser/replay.js'; import { chatChoices } from '../workers/own-chats.js';

type Source = 'memory' | 'schedule' | 'team' | 'site' | 'server' | 'turn' | 'finding' | 'recording' | 'command';
type Context = Pick<Booted, 'folder' | 'repo' | 'store' | 'tasks' | 'front'>;

const teams = async (b: Context): Promise<Result<readonly CommandChoice[], string>> => {
  const key = b.store.doorOf(LINEAR_DOOR);
  if (key === null) return err('Connect Linear first, then choose a team.');
  const who = await whoIs({ key, dial: fetch });
  return who.ok ? ok(who.value.teams.nodes.map((t) => ({ value: t.key, label: t.name, description: t.key }))) : who;
};

const localOptions = (b: Context, source: Source, taskId: string): readonly CommandChoice[] | null => {
  if (source === 'site') return (b.store.loginOrigins().map((value) => ({ value, label: value })));
  if (source === 'memory') return (listMemories(b.store, { repo: b.repo }).map((m) => ({ value: memoryRef(m.id), label: `${memoryRef(m.id)} · ${m.text}`, description: `${m.kind} · ${m.source} · ${(m.repo ?? '') || 'every repo'}` })));
  if (source === 'finding') return (findingsOf(b.store, taskId).map((f, i) => ({ value: String(i + 1), label: f.claim, description: `${f.severity} · ${placeOf(f)}${f.superseded === undefined ? '' : ' · already overruled'}` })));
  return null;
};

export const commandOptions = async (b: Context, source: Source, taskId: string, url = ''): Promise<Result<readonly CommandChoice[], string>> => {
  if (source === 'recording') return replayChoices(b.repo, url);
  if (source === 'command') return ok(await b.front.cliMenu());
  if (source === 'team') return teams(b);
  if (source === 'turn') return b.tasks.turnChoices?.(taskId) ?? err('Turn choices are not available in this daemon.');
  const local = localOptions(b, source, taskId);
  if (local !== null) return ok(local);
  const config = await readConfig(paths.config);
  return source === 'server'
    ? ok(config.context.map((s) => ({ value: s.name, label: s.name, description: s.url || s.command.join(' ') })))
    : ok(config.schedules.filter((s) => s.folder === b.folder).map((s, i) => ({ value: String(i + 1), label: `${s.when} · ${s.line}`, description: schedulePreview(s.when).text })));
};

export const commandOptionHandlers = (b: Context): readonly (readonly [string, Handler])[] => [
  ['command.options', taking(commandOptionsParams, 'command.options needs {source, cli?, taskId?, url?}', (p) => p.source === 'chat' ? chatChoices(p.cli, b.repo) : commandOptions(b, p.source, p.taskId, p.url))],
  ['schedule.preview', taking(schedulePreviewParams, 'schedule.preview needs {when}', (p) => Promise.resolve(ok(schedulePreview(p.when))))],
];
