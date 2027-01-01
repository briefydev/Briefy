// The timers a chat's CLI has set, as its Stop hook lists them, and when a one-shot among them is due.
import { z } from 'zod';
import { localDay, localTime } from './time.js';

/** One timer as the CLI lists it: a one-shot's five cron fields name one minute; a recurring one fires on every match. */
export type ChatTimer = { readonly id: string; readonly schedule: string; readonly recurring: boolean; readonly prompt: string };

const FIELDS = 5;
const WHOLE = /^\d+$/u;
const YEARS_AHEAD = 1;

/** **When a one-shot is due**: the first minute its fields match after `after`, in local time, so a list seen on
 *  31 December names a time on 1 January in the next year. Null for a recurring timer, or fields that name no one minute. */
export const dueAfter = (timer: ChatTimer, after: number): number | null => {
  const fields = timer.schedule.trim().split(/\s+/u);
  if (timer.recurring || fields.length !== FIELDS || !fields.slice(0, FIELDS - 1).every((f) => WHOLE.test(f))) return null;
  const [minute = 0, hour = 0, day = 1, month = 1] = fields.map(Number);
  const year = new Date(after).getFullYear();
  for (const y of [year, year + YEARS_AHEAD]) {
    const at = new Date(y, month - 1, day, hour, minute).getTime();
    if (at > after) return at;
  }
  return null;
};

/** How a timer is named in a line: a one-shot by its local day and minute, a recurring one by its cron. */
export const timerWhen = (timer: ChatTimer, seenAt: number): string => {
  const due = dueAfter(timer, seenAt);
  return due === null ? timer.schedule : `${localDay(due)} ${localTime(due)}`;
};

/** A prompt on one line, as a reminder is named. */
export const timerWords = (timer: ChatTimer): string => timer.prompt.replace(/\s+/gu, ' ').trim();

/** `daemon.timers`: the reminders the chats' CLIs had set, by the newest list each kept, that are still to come. */
export const timersResult = z.array(z.object({ repo: z.string(), prompt: z.string(), when: z.string() }));
export type PendingTimer = z.infer<typeof timersResult>[number];
