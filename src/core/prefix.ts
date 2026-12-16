// The cached prefix (R1 §3.2): segments joined in a fixed order, hashed so drift is caught before it costs 10×.
import { createHash } from 'node:crypto';

export type Segment = { readonly name: string; readonly text: string };

export type Prefix = { readonly text: string; readonly hash: string; readonly segments: readonly Segment[] };

const SEPARATOR = '\n\n';

export const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex');

export const assemblePrefix = (segments: readonly Segment[]): Prefix => {
  const text = segments.flatMap((s) => (s.text === '' ? [] : [s.text])).join(SEPARATOR);
  return { text, hash: hashOf(text), segments };
};

