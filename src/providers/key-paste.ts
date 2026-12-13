// Copy formatting is removed before the existing key door asks the vendor. Only a whole key or its own environment
// assignment is accepted: arbitrary text and multiple keys are never searched for a secret to save. A typed line is
// searched only to hold it back, and its key kept only on the person's word on a card (`key-in-line.ts`).
import { err, ok, type Result } from '../core/result.js';
import { KEYS, type KeySpec } from './keys.js';

/** Invisible separators introduced by rich-text copying cannot be part of these ASCII API keys. */
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/gu;
const SPACE = /\s/gu;
const ASSIGNMENT = /^(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*/u;
const KEY_BOUNDARY = /(?<=\s)(?=sk-)/u;
const QUOTES: Readonly<Record<string, string>> = { '"': '"', "'": "'", '`': '`', '“': '”', '‘': '’' };
/** Bounds both normalization and the value handed to the model-list request. */
const MAX_PASTE_CHARS = 4096;

const unquote = (text: string): string => {
  const last = QUOTES[text[0] ?? ''];
  return last !== undefined && text.endsWith(last) ? text.slice(1, -1).trim() : text;
};

/** A wrapped body can itself contain a short `sk-` fragment; only complete candidates make a paste ambiguous. */
const multipleKeys = (text: string): boolean =>
  text.split(KEY_BOUNDARY).filter((part) => KEYS.some((spec) => spec.shape.test(part.replace(SPACE, '')))).length > 1;

/** A full paste, normalized without changing key characters or exposing any of them in an error. */
export const keyPaste = (spec: KeySpec, pasted: string): Result<string, string> => {
  if (pasted.length > MAX_PASTE_CHARS) return err(`${spec.name} not kept — paste one full API key, without surrounding text`);
  let text = pasted.replace(INVISIBLE, '').trim();
  const assignment = ASSIGNMENT.exec(text);
  if (assignment !== null) {
    if (assignment[1] !== spec.env) return err(`${spec.name} not kept — this field takes ${spec.env}; paste its full API key`);
    text = text.slice(assignment[0].length).trim();
  }
  text = unquote(text);
  if (text === '') return err(`${spec.name}: nothing kept — no key`);
  if (multipleKeys(text)) return err(`${spec.name} not kept — multiple keys pasted; paste just one`);
  const key = text.replace(SPACE, '');
  if (spec.vendor === 'openai' && key.startsWith('sk-ant-')) return err(`${spec.name} not kept — this is an Anthropic credential; paste the full API key from ${spec.make}`);
  if (!spec.shape.test(key)) {
    const login = spec.vendor === 'anthropic' ? ' — subscription tokens belong in Claude Code’s own sign-in' : '';
    return err(`${spec.name} not kept — that is not one of its keys; paste the full API key from ${spec.make}${login}`);
  }
  return ok(key);
};
