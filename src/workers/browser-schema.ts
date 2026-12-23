// Shared browser messages: safe to load in a worker CLI without the daemon’s execution code.
import { z } from 'zod';
import { GOAL } from '../core/budgets.js';
import { pressDoes } from '../drive/steps.js';

/** What a click does, as the worker declares it: Briefy asks before every click not declared to only read. */
const clickDoes = pressDoes.optional().describe('for click: what the click does — reads (only reads or moves around: opens a page, a tab, a menu), changes (leaves something changed: sends, saves, posts, books), removes (takes something away: deletes, discards, unfollows, revokes), pays (spends money). Left out, it is taken as changes; Briefy asks the user before every click that changes, removes or pays.');

const nextField = z.discriminatedUnion('action', [
  z.object({ action: z.literal('click'), selector: z.string().min(1), does: clickDoes }),
  z.object({ action: z.enum(['type', 'select']), selector: z.string().min(1), text: z.string() }),
]);

export const browserToolShape = {
  action: z.enum(['open', 'click', 'type', 'select', 'text', 'screenshot', 'console', 'network', 'answer', 'cancel', 'pending']),
  url: z.string().optional().describe('for open'),
  selector: z.string().optional().describe('for click, type or select: a selector from Page controls, a CSS selector or text=…'),
  text: z.string().optional().describe('for type: exact text; for select: exact visible option label'),
  does: clickDoes,
  readAfter: z.boolean().optional().describe('for open, click, type or select: return the updated task page and its controls; false requests just the receipt'),
  then: z.array(nextField).min(1).max(GOAL.steps - 1).optional().describe('After open, type or select, fill known fields on the same page in order. A click can appear only last. Each step checks permissions and stops on failure.'),
  decision: z.string().optional().describe('for answer: the decision returned by a worker-owned drive'),
  target: z.enum(['task', 'paired']).optional().describe('for screenshot: task (default) is the headless page; paired is this task’s current browser do/check/read page, including popups'),
};

export type BrowserInput = z.infer<z.ZodObject<typeof browserToolShape>>;

/** The caller can read the required answer even if it shortens the page evidence. */
const driveDecision = z.discriminatedUnion('kind', [
  z.object({ decision: z.string().min(1), kind: z.literal('plan'), requiredAnswer: z.object({ steps: z.literal('array') }) }),
  z.object({ decision: z.string().min(1), kind: z.literal('verify'), requiredAnswer: z.object({ pass: z.literal('boolean') }) }),
]);
export type DriveDecision = z.infer<typeof driveDecision>;

/** MCP's existing text/image result, also carried by the worker's existing file relay. */
export const browserReplySchema = z.object({
  content: z.array(z.discriminatedUnion('type', [
    z.object({ type: z.literal('text'), text: z.string() }),
    z.object({ type: z.literal('image'), data: z.base64().min(1), mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']) }),
  ])).min(1),
  isError: z.boolean().optional(),
  workerDrive: z.literal(true).optional(),
  structuredContent: driveDecision.optional(),
});
export type BrowserReply = z.infer<typeof browserReplySchema>;

/** A worker tool's answer as the MCP result it already is, images included; anything else says so as an error. */
export const mcpResult = (value: unknown): Record<string, unknown> => {
  const parsed = browserReplySchema.safeParse(value);
  return parsed.success ? parsed.data : { isError: true, content: [{ type: 'text', text: 'worker tool returned an invalid MCP result' }] };
};
