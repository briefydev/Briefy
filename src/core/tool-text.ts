// **A tool's answer as the model reads it**: words as words. Every answer went as JSON, so a file or a command's output
// reached the model as one quoted line with `\n` in it, where its own CLI hands it the text (2026-12-15). A value that
// carries a `text` says its other facts first, then the text; anything else is JSON still.
import { isObject } from './schema.js';

export const toolText = (value: unknown): string => {
  if (typeof value === 'string') return value === '' ? '(no output)' : value;
  if (!isObject(value) || typeof value['text'] !== 'string') return value === undefined ? '(no output)' : JSON.stringify(value);
  const { text, ...facts } = value;
  return Object.keys(facts).length === 0 ? toolText(text) : `${JSON.stringify(facts)}\n${text}`;
};

/** The same as an MCP answer: what the chat's own servers say (`providers/mcp-rpc.ts Served.result`). */
export const textResult = (value: unknown): Record<string, unknown> => ({ content: [{ type: 'text', text: toolText(value) }], isError: false });
