// The chat CLI's own background work, in the crew's place when no worker is there to show.
import type { CliTask } from '../../core/chat-work.js';
import { localTime } from '../../core/time.js';
import { clipWords } from '../paint/lay.js';
import { c, type Row } from '../paint/model.js';
import { groundOf, inkOf } from '../theme.js';
import { BAR_COLUMN, INDENT, line } from './sidebar-crew.js';

/** The CLI's task types in the crew's words; a type not named here is shown as the CLI says it. */
const KIND_WORD: Readonly<Record<string, string>> = { local_bash: 'shell', local_agent: 'agent', remote_agent: 'remote agent', local_workflow: 'workflow', monitor: 'monitor', mcp_task: 'MCP task' };

/** Two rows, as every crew entry: the first task's kind and when it began, with how many more, then its own words cut
 *  to the width with the cut shown. Nothing here moves by the clock. */
export const cliRows = (tasks: readonly CliTask[], width: number): readonly Row[] => {
  const ground = groundOf('sidebarBg'), room = Math.max(1, width - BAR_COLUMN - INDENT), pad = c('plain', ' '.repeat(INDENT));
  const [first] = tasks;
  if (first === undefined) return [];
  const more = tasks.length > 1 ? ` · +${String(tasks.length - 1)} more` : '';
  const head = `chat · ${KIND_WORD[first.kind] ?? first.kind} since ${localTime(first.since)}${more}`;
  return [line(ground, [pad, c(inkOf('subtext0'), clipWords(head, room))], width), line(ground, [pad, c(inkOf('overlay0'), clipWords(first.line, room))], width)];
};
