// Only public identifiers belong in Git. The downloaded rows and their answers stay in the protected local store.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const revision = z.string().regex(/^[a-f0-9]{40}$/u);
export const outsidePinSchema = z.object({
  kind: z.literal('swe-bench-multilingual'),
  dataset: revision, harness: revision, base: revision,
  record: z.string().regex(/^[a-f0-9]{64}$/u),
});
type OutsidePin = z.infer<typeof outsidePinSchema>;
export type OutsideTask = { readonly id: string; readonly benchmark: OutsidePin };

export const digest = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');
export const outsideRoot = (): string => {
  const root = process.env['BRIEFY_OUTSIDE_ROOT'];
  if (root === undefined || root === '') throw new Error('set BRIEFY_OUTSIDE_ROOT to the prepared outside-bench directory');
  return realpathSync(root);
};

const recordSchema = z.object({
  instance_id: z.string(), repo: z.literal('vuejs/core'), base_commit: revision,
  problem_statement: z.string(), test_patch: z.string(),
  FAIL_TO_PASS: z.array(z.string()).nonempty(), PASS_TO_PASS: z.array(z.string()),
});
export type OutsideRecord = z.infer<typeof recordSchema>;

/** Deliberately no gold-patch field: only the separate, owner-run proof may read that answer. */
export const outsideRecord = (task: OutsideTask): OutsideRecord => {
  if (!/^vuejs__core-\d+$/u.test(task.id)) throw new Error('unsupported outside instance id');
  const raw = readFileSync(join(outsideRoot(), 'data', 'records', `${task.id}.json`), 'utf8');
  if (digest(raw) !== task.benchmark.record) throw new Error(`${task.id}: protected record hash differs from the pin`);
  const row = recordSchema.parse(JSON.parse(raw));
  if (row.instance_id !== task.id || row.base_commit !== task.benchmark.base) throw new Error(`${task.id}: dataset identity differs from the pin`);
  return row;
};

export const outsideGradeSchema = z.object({
  instance: z.string(), pins: outsidePinSchema,
  protocol: z.literal('swe-bench-multilingual-local-vue-v1'),
  status: z.enum(['passed', 'failed', 'unavailable']),
  submitted: z.string().nullable(), diagnostic: z.string(),
  failToPass: z.record(z.string(), z.string()), passToPass: z.record(z.string(), z.string()),
});
export type OutsideGrade = z.infer<typeof outsideGradeSchema>;
