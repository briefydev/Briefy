import { z } from 'zod';
import { stampedSchema, type Stamped } from './events.js';
import { unreadFrom } from './schema.js';

export type { Stamped };

const numbered = z.object({ seq: z.number() });
/** **One event as a client was sent it: read, or counted.** An event of a type or shape this build has no reader for
 *  (a newer daemon's) is none, and is counted once under its seq as a thing this build cannot show
 *  (`schema.ts unreadTotal`), however often it is replayed. */
export const readStamped = (raw: unknown): readonly Stamped[] => {
  const read = stampedSchema.safeParse(raw);
  if (read.success) return [read.data];
  const seq = numbered.safeParse(raw);
  unreadFrom(`event:${seq.success ? String(seq.data.seq) : 'unnumbered'}`, 1);
  return [];
};
