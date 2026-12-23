import { z } from 'zod';

const commandChoice = z.object({ value: z.string(), label: z.string(), description: z.string().optional() });
export const commandChoices = z.array(commandChoice);
export type CommandChoice = z.infer<typeof commandChoice>;
export const commandOptionsParams = z.object({ source: z.enum(['memory', 'schedule', 'team', 'site', 'server', 'turn', 'finding', 'recording', 'command', 'chat']), cli: z.string().default(''), taskId: z.string().default(''), url: z.string().default('') });
export const schedulePreviewParams = z.object({ when: z.string() });
export const schedulePreviewResult = z.object({ valid: z.boolean(), text: z.string() });
export const commandPreviewParams = z.object({ name: z.enum(['/publish', '/export', '/drop', '/undo', '/checks write', '/pause all', '/kill all', '/drive revoke', '/replay', '/race']), values: z.record(z.string(), z.string()).default({}) });
