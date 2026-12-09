import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { strictJsonSchema, toJsonSchema, typeSaid } from './schema.js';

describe('schema', () => {
  it('drops $schema and produces an object schema', () => {
    const s = toJsonSchema(z.object({ a: z.string() }));
    expect(s['$schema']).toBeUndefined();
    expect(s['type']).toBe('object');
  });
  it('closes objects and makes optional properties required-but-nullable for strict vendors', () => {
    const s = strictJsonSchema(toJsonSchema(z.object({ a: z.string(), b: z.number().optional(), c: z.object({ d: z.string().optional() }) })));
    expect(s['additionalProperties']).toBe(false);
    expect(s['required']).toEqual(['a', 'b', 'c']);
    const props = z.object({ b: z.unknown(), c: z.object({ required: z.array(z.string()), additionalProperties: z.boolean() }) }).parse(s['properties']);
    expect(props.b).toEqual({ anyOf: [{ type: 'number' }, { type: 'null' }] });
    expect(props.c.required).toEqual(['d']);
    expect(props.c.additionalProperties).toBe(false);
  });
  it('writes a schema as the type of the value it takes: every choice, the fields it does not require marked, nothing more', () => {
    const shape = z.object({
      verb: z.enum(['kill', 'pause']),
      id: z.string().default('').describe('the task id'),
      args: z.array(z.string().min(1)).min(1),
      count: z.number().int().positive().optional(),
      kinds: z.array(z.enum(['rule', 'fact'])).default([]),
      facts: z.array(z.object({ words: z.string(), replaces: z.number().int().nullable().default(null) })).default([]),
      none: z.object({}),
    });
    expect(typeSaid(toJsonSchema(shape))).toBe('{verb: "kill"|"pause", id?: string, args: string[], count?: number, kinds?: ("rule"|"fact")[], facts?: {words: string, replaces?: number|null}[], none: {}}');
    expect(typeSaid({})).toBe('unknown');
  });
});
