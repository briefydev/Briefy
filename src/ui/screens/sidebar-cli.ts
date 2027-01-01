// The chat CLI's own background work, as the workers panel draws it after the active workers.
import type { CliTask } from '../../core/chat-work.js';
import { localTime } from '../../core/time.js';
import { clipWords } from '../paint/lay.js';
import { c, widthOf, type Row } from '../paint/model.js';
import { groundOf, inkOf } from '../theme.js';
import { BAR_COLUMN, INDENT, line } from './sidebar-crew.js';

/** The CLI's task types in the panel's words; a type not named here is shown as the CLI says it. */
const KIND_WORD: Readonly<Record<string, string>> = { local_bash: 'shell', local_agent: 'agent', remote_agent: 'remote agent', local_workflow: 'workflow', monitor: 'monitor', mcp_task: 'MCP task' };

/** Two rows, as every workers entry: the first task's kind and when it began, with how many more, then its own words
 *  cut to the width with the cut shown. Nothing here moves by the clock. */
export const cliRows = (tasks: readonly CliTask[], width: number): readonly Row[] => {
  const ground = groundOf('sidebarBg'), room = Math.max(1, width - BAR_COLUMN - INDENT), pad = c('plain', ' '.repeat(INDENT));
  const [first] = tasks;
  if (first === undefined) return [];
  const kind = `chat · ${KIND_WORD[first.kind] ?? first.kind}`, more = tasks.length > 1 ? ` · +${String(tasks.length - 1)} more` : '';
  // Where it is narrow the start goes first, then the count: what runs is the last to be cut.
  const heads = [`${kind} since ${localTime(first.since)}${more}`, `${kind}${more}`, kind];
  const head = heads.find((h) => widthOf(h) <= room) ?? clipWords(kind, room);
  return [line(ground, [pad, c(inkOf('subtext0'), head)], width), line(ground, [pad, c(inkOf('overlay0'), clipWords(first.line, room))], width)];
};
