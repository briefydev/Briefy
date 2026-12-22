// Completion evidence is separate from reusable check proof: accepting red and running no gate are distinct.
import { z } from 'zod';
import { wireEnum } from './schema.js';

export const completionRef = z.object({
  receipt: z.string(),
  head: z.string().regex(/^[0-9a-f]{40}$/u),
  tree: z.string().regex(/^[0-9a-f]{40}$/u),
  disposition: wireEnum(['passing', 'accepted', 'ungated']),
});
export type CompletionRef = z.infer<typeof completionRef>;

/** Part metadata extends the task's existing request fingerprint, never a second work identity. */
export const acceptedPartRef = z.object({ receipt: z.string().min(1), index: z.number().int().positive(), text: z.string().min(1) });
export type AcceptedPartRef = z.infer<typeof acceptedPartRef>;
