// **The slash commands an agent CLI offers its chat**: the list its session says, whole again at each change. A line that
// is one goes to the agent as it was typed (`core/cli-commands.ts` decides which lines are).
import { z } from 'zod';
import type { CliCommand } from '../core/cli-commands.js';

const command = z.object({ name: z.string().min(1), description: z.string(), input: z.object({ hint: z.string() }).nullish() });
const listing = z.object({ sessionUpdate: z.literal('available_commands_update'), availableCommands: z.array(z.unknown()) });

/** The CLI's other names for what a chat never passes on (`core/commands.ts isKept`): each is listed as one of that
 *  command's names. A CLI lists them apart, with nothing that says they do the same. */
const SAME_AS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  copilot: {
    'allow-all': 'permissions', yolo: 'permissions', 'reset-allowed-tools': 'permissions', cwd: 'add-dir', cd: 'add-dir', worktree: 'add-dir', move: 'add-dir',
    new: 'clear', reset: 'clear', continue: 'resume', models: 'model', user: 'login',
  },
  cursor: { 'auto-run': 'permissions', 'new-chat': 'clear' },
};

/** The commands an update lists; null for any other update, and for a list in another shape. */
export const commandsOf = (front: string | undefined, update: Readonly<Record<string, unknown>>): readonly CliCommand[] | null => {
  const said = listing.safeParse(update).data;
  if (said === undefined) return null;
  const same = new Map(Object.entries(SAME_AS[front ?? ''] ?? {}));
  return said.availableCommands.flatMap((c) => command.safeParse(c).data ?? []).map(({ name, description, input }) => {
    const kept = same.get(name);
    return { name, description, argumentHint: input?.hint ?? '', ...(kept === undefined ? {} : { aliases: [kept] }) };
  });
};
