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

/** **What a pass means**, for the verifier that gives one and the store that keeps it: no check is red. A note that
 *  refuses nothing is a held check marked `warning`, never a red one beside a pass. */
export const noneRed = (checks: readonly { readonly ok: boolean }[]): boolean => checks.every((c) => c.ok);

/** Part metadata extends the task's existing request fingerprint, never a second work identity. */
export const acceptedPartRef = z.object({ receipt: z.string().min(1), index: z.number().int().positive(), text: z.string().min(1) });
export type AcceptedPartRef = z.infer<typeof acceptedPartRef>;
