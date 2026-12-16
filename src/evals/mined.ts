// A row mined from the owner's own notes (E80, E81): what the learned-rule tests read of it.
import { z } from 'zod';

/** What every mined row carries, whatever corpus it belongs to: its id, the owner's own line, the voice it is in
 *  and the note it came from. Each test extends this with what it is measuring. */
export const minedRow = z.object({ id: z.string(), input: z.string(), source: z.string() });
