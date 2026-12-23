// A question your own tool server asks you while its tool runs (MCP elicitation), put on Briefy's card as the CLI puts it
// in its own dialog: one card a field, in the server's order, each saying which server asks. Every card can say no to the
// server, and where nobody answers the server is told no: never a guess, and never Briefy's own words as an answer.
import type { OnElicitation, Options } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { FRONT } from '../core/budgets.js';
import type { OwnDoor } from './types.js';

type Given = Awaited<ReturnType<OnElicitation>>;
type Value = string | number | boolean | string[];
type Choice = { readonly value: string; readonly label: string };

/** Said in words a server is unlikely to offer itself, so its own `decline` or `skip` stays an answer. */
const DECLINE = 'don’t answer', SKIP = 'leave it out', YES = 'yes', NO = 'no', OPENED = 'I opened it', SEND = 'accept';
const titled = z.array(z.object({ const: z.string(), title: z.string().optional() }));
const values = z.object({ enum: z.array(z.string()).optional(), enumNames: z.array(z.string()).optional(), oneOf: titled.optional(), anyOf: titled.optional() });
const field = values.extend({ type: z.string().default('string'), title: z.string().optional(), description: z.string().default(''), default: z.unknown().optional(), items: values.optional() });
type Field = z.infer<typeof field>;
const form = z.object({ properties: z.record(z.string(), field).default({}), required: z.array(z.string()).default([]) });

const choicesOf = (f: Field): readonly Choice[] => {
  const from = f.type === 'array' ? f.items ?? {} : f;
  const named = from.oneOf ?? from.anyOf;
  if (named !== undefined) return named.map((c) => ({ value: c.const, label: c.title ?? c.const }));
  return (from.enum ?? []).map((value, i) => ({ value, label: from.enumNames?.[i] ?? value }));
};
const picked = (choices: readonly Choice[], said: string): string | undefined => choices.find((c) => c.label === said || c.value === said)?.value;

const severalOf = (choices: readonly Choice[], said: string): string[] | undefined => {
  const parts = said.split(',').map((part) => part.trim()).filter((part) => part !== '');
  const taken = parts.map((part) => (choices.length === 0 ? part : picked(choices, part)));
  return taken.every((part) => part !== undefined) ? taken : undefined;
};
const numberOf = (f: Field, said: string): number | undefined => {
  const n = said.trim() === '' ? Number.NaN : Number(said);
  return Number.isFinite(n) && (f.type !== 'integer' || Number.isInteger(n)) ? n : undefined;
};
const booleanOf = (said: string): boolean | undefined => (said === YES ? true : said === NO ? false : undefined);

/** What was said, as the field's own type; undefined where it is none, so the field is asked again. */
const valueOf = (f: Field, choices: readonly Choice[], said: string): Value | undefined => {
  if (f.type === 'array') return severalOf(choices, said);
  if (f.type === 'boolean') return booleanOf(said);
  if (f.type === 'number' || f.type === 'integer') return numberOf(f, said);
  return choices.length === 0 ? said : picked(choices, said);
};

const WANTS: Readonly<Record<string, string>> = { boolean: 'yes or no', number: 'a number', integer: 'a whole number', array: 'one or more, with commas between' };
type Card = { readonly text: string; readonly options: readonly string[] };
const lines = (...all: readonly string[]): string => all.filter((line) => line !== '').join('\n');
const keysOf = (f: Field, choices: readonly Choice[]): readonly string[] => (f.type === 'boolean' ? [YES, NO] : f.type === 'array' ? [] : choices.map((c) => c.label));
/** A choice has a key while they all fit on the card. **A field answered by typing has no keys at all**: `1` typed at a
 *  number is that number, never the first row of the card. Its ways out stand in the card's words, to be typed too. */
const cardOf = (name: string, f: Field, { choices, optional }: { readonly choices: readonly Choice[]; readonly optional: boolean }): Card => {
  const ends = optional ? [SKIP, DECLINE] : [DECLINE], keys = keysOf(f, choices);
  const keyed = keys.length > 0 && keys.length + ends.length <= FRONT.askMaxOptions;
  return {
    text: lines(
      [f.title ?? name, f.description].filter((s) => s !== '').join(': '), WANTS[f.type] ?? '',
      choices.length > 0 && !keyed ? `one of: ${choices.map((c) => c.label).join(', ')}` : '', f.default === undefined ? '' : `its default: ${JSON.stringify(f.default)}`,
      keyed ? '' : `or type: ${ends.join(', or: ')}`,
    ),
    options: keyed ? [...keys, ...ends] : [],
  };
};

/** A keyboard's own apostrophe leaves the card too. */
const typed = (said: string | null): string | null => (said?.trim().replace("'", '’') === DECLINE ? DECLINE : said);

type Ask = (text: string, options: readonly string[]) => Promise<string | null>;
type Said = { readonly value?: Value };
/** One field asked until what is said fits it; null where the person declined, or nobody answered. */
const fieldSaid = async (ask: Ask, name: string, { f, optional }: { readonly f: Field; readonly optional: boolean }): Promise<Said | null> => {
  const choices = choicesOf(f), card = cardOf(name, f, { choices, optional });
  for (let again = ''; ; again = 'That does not fit this field.\n') {
    const said = typed(await ask(`${again}${card.text}`, card.options));
    if (said === null || said === DECLINE) return null;
    if (optional && said === SKIP) return {};
    const value = valueOf(f, choices, said);
    if (value !== undefined) return { value };
  }
};

const formSaid = async (ask: Ask, schema: unknown): Promise<Given> => {
  const { properties, required } = form.parse(schema ?? {});
  const fields = Object.entries(properties), content: Record<string, Value> = {};
  if (fields.length === 0) return { action: await ask('', [SEND, DECLINE]) === SEND ? 'accept' : 'decline' };
  for (const [name, f] of fields) {
    const said = await fieldSaid(ask, name, { f, optional: !required.includes(name) });
    if (said === null) return { action: 'decline' };
    if (said.value !== undefined) content[name] = said.value;
  }
  return { action: 'accept', content };
};

/** The link is shown whole and opened by the person alone: the server wrote it. */
const linkSaid = async (ask: Ask, url: string): Promise<Given> =>
  ({ action: await ask(`Open this link yourself, if you trust it: ${url}`, [OPENED, DECLINE]) === OPENED ? 'accept' : 'decline' });

export const elicited = (own: OwnDoor): NonNullable<Options['onElicitation']> => async (r, { signal }) => {
  const ask: Ask = async (text, options) => {
    const said = await own.question?.(lines(`Your tool server ${r.serverName} asks: ${r.message}`, text), options, signal);
    return said?.ok === true ? said.value : null;
  };
  return r.mode === 'url' && r.url !== undefined ? linkSaid(ask, r.url) : formSaid(ask, r.requestedSchema);
};
