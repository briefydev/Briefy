// Every word told over the wire or read back from the store is read through `wireEnum`, or is exact on purpose
// (`exactEnum`). A closed enum in a reply or an event fails the whole of it on one word a newer build added.
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { stampedSchema } from './events.js';
import * as rpc from './rpc.js';
import { isObject } from './schema.js';

// Which enums were made exact on purpose is this test's question alone, so it keeps the list: the product only makes them.
const exact = vi.hoisted(() => new WeakSet<object>());
vi.mock('./schema.js', async (load) => {
  const real = await load<typeof import('./schema.js')>();
  const exactEnum: typeof real.exactEnum = (values) => {
    const made = real.exactEnum(values);
    exact.add(made);
    return made;
  };
  return { ...real, exactEnum };
});
const isExact = (schema: z.ZodType): boolean => exact.has(schema);

/** What the daemon is asked: a request it does not understand is refused whole, so its enums stay closed. */
const ASKED = /(?:Params|Ask)$|^request$/u;

const isSchema = (value: unknown): value is z.ZodType => value instanceof z.ZodType;

/** The schemas one schema is made of. */
const partsOf = (schema: z.ZodType): readonly z.ZodType[] => {
  const def: Record<string, unknown> = { ...schema.def };
  const direct = ['element', 'innerType', 'in', 'out', 'left', 'right', 'keyType', 'valueType', 'rest'].map((key) => def[key]);
  const shape: readonly unknown[] = isObject(def['shape']) ? Object.values(def['shape']) : [];
  const listed = [def['options'], def['items']].flatMap((list): readonly unknown[] => (Array.isArray(list) ? list : []));
  const lazy = schema instanceof z.ZodLazy ? [schema.unwrap()] : [];
  return [...direct, ...shape, ...listed, ...lazy].filter(isSchema);
};

/** A union that reads any string: a known word, or an unknown one kept. */
const readsAnyWord = (schema: z.ZodType): boolean => schema instanceof z.ZodUnion && partsOf(schema).some((part) => part instanceof z.ZodPipe && partsOf(part).some((p) => p instanceof z.ZodString));

/** Where each closed enum sits under `schema`, by the path to it. `caught` is whether a fallback already covers it. */
const closedEnums = (schema: z.ZodType, path: string, seen: Set<z.ZodType>, caught = false): readonly string[] => {
  if (seen.has(schema)) return [];
  seen.add(schema);
  if (schema instanceof z.ZodEnum) return caught || isExact(schema) ? [] : [`${path}: ${Object.keys(schema.def.entries).join('|')}`];
  if (readsAnyWord(schema)) return [];
  const named = schema instanceof z.ZodObject ? Object.entries(schema.def.shape) : null;
  if (named !== null) return named.flatMap(([key, part]) => (isSchema(part) ? closedEnums(part, `${path}.${key}`, seen, caught) : []));
  return partsOf(schema).flatMap((part) => closedEnums(part, path, seen, caught || schema instanceof z.ZodCatch));
};

describe('the wire schemas', () => {
  it('finds a closed enum wherever it sits, and passes one read as a wire word, caught, or exact on purpose', async () => {
    const { exactEnum, wireEnum } = await import('./schema.js');
    const open = z.object({ a: wireEnum(['x']), b: exactEnum(['x']), c: z.enum(['x']).catch('x'), d: z.array(z.object({ e: wireEnum(['x']).optional() })) });
    expect(closedEnums(open, 'open', new Set())).toEqual([]);
    const closed = z.object({ a: z.enum(['x', 'y']), list: z.array(z.union([z.object({ b: z.enum(['z']).optional() }), z.string()])), deep: z.record(z.string(), z.enum(['w']).nullable()) });
    expect(closedEnums(closed, 'closed', new Set())).toEqual(['closed.a: x|y', 'closed.list.b: z', 'closed.deep: w']);
  });

  it('reads no reply and no event through a closed enum', () => {
    const replies = Object.entries(rpc).flatMap(([name, value]): readonly (readonly [string, z.ZodType])[] => (isSchema(value) && !ASKED.test(name) ? [[name, value]] : []));
    expect(replies.length).toBeGreaterThan(20);
    const seen = new Set<z.ZodType>();
    expect([...replies, ['event', stampedSchema] as const].flatMap(([name, schema]) => closedEnums(schema, name, seen))).toEqual([]);
  });

  it('keeps a word it does not know as it was sent, and a known one as it is', async () => {
    const { isUnknown, rawOf, wireEnum } = await import('./schema.js');
    const word = wireEnum(['up', 'down']);
    expect(word.parse('up')).toBe('up');
    const kept = word.parse('sideways');
    expect(isUnknown(kept) && rawOf(kept)).toBe('sideways');
    // Read back from the store by this or another build, it is the same word, not one prefixed twice.
    expect(word.parse(kept)).toBe(kept);
    expect(word.safeParse(7).success).toBe(false);
  });
});
