// **One bad field is not the whole output**: what the report schema refuses is dropped and named, never everything else
// the worker said with it (`report.ts parseWorkerOutput`).
import type { z } from 'zod';
import type { WorkerOutput } from './report.js';

/** The value without each part an issue names: the item of a list an issue is inside, else the whole field. `kind`
 *  is never dropped: without it nothing says what the output is. */
const without = (value: Record<string, unknown>, issues: readonly z.core.$ZodIssue[]): Record<string, unknown> => {
  const items = new Set(issues.flatMap(({ path: [key, at] }) => (typeof key === 'string' && typeof at === 'number' && Array.isArray(value[key]) ? [`${key}:${String(at)}`] : [])));
  const fields = new Set(issues.flatMap(({ path: [key, at] }) => (typeof key === 'string' && key !== 'kind' && !(typeof at === 'number' && Array.isArray(value[key])) ? [key] : [])));
  return Object.fromEntries(Object.entries(value).filter(([key]) => !fields.has(key)).map(([key, v]) => [key, Array.isArray(v) ? v.filter((_, i) => !items.has(`${key}:${String(i)}`)) : v]));
};
/** **One bad field is not the whole report**: a confidence of 85, a change without its note or a list given as text
 *  was refused with everything else the worker said. Each part the schema refuses is dropped and named, the rest kept;
 *  null only where nothing is left to drop. */
export const salvaged = <T>(schema: z.ZodType<T>, value: Record<string, unknown>): { readonly data: T; readonly dropped: readonly string[] } | null => {
  const dropped: string[] = [];
  for (let current = value; ;) {
    const read = schema.safeParse(current);
    if (read.success) return { data: read.data, dropped };
    const next = without(current, read.error.issues);
    if (JSON.stringify(next) === JSON.stringify(current)) return null;
    dropped.push(...read.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`));
    current = next;
  }
};
/** The paragraph a report's notes carry for what was dropped, or ''. */
export const droppedNote = (dropped: readonly string[] = []): string => (dropped.length === 0 ? '' : `Briefy dropped what the report schema refused — ${dropped.join('; ')}`);
/** What was dropped, kept with the report and in its notes, so the trace says why a field the worker wrote is not there. */
export const noted = (output: WorkerOutput, dropped: readonly string[]): WorkerOutput =>
  dropped.length === 0 || output.kind !== 'report' ? output : { ...output, dropped: [...dropped], notes: [output.notes ?? '', droppedNote(dropped)].filter((n) => n !== '').join('\n\n') };

/** What stands for the one field a kind cannot be read without, where its worker left it out. */
export const NO_SUMMARY = 'no headline: the report had no summary';
const REQUIRED: Readonly<Record<WorkerOutput['kind'], readonly [field: string, standIn: string]>> = { report: ['summary', NO_SUMMARY], checkpoint: ['goal', ''] };

/** **The one required field left out is not the whole output**: everything else the worker said is kept, the field
 *  stood in for and named. An output that said nothing else is left to be refused: there is nothing to keep. */
export const required = (said: Record<string, unknown>, kind: WorkerOutput['kind']): { readonly value: Record<string, unknown>; readonly dropped: readonly string[] } => {
  const [field, standIn] = REQUIRED[kind];
  const alone = Object.keys(said).every((key) => key === 'kind' || key === 'brief' || key === field);
  return typeof said[field] === 'string' || alone ? { value: said, dropped: [] } : { value: { ...said, [field]: standIn }, dropped: [`${field}: left out`] };
};
