// The registry is logic that never changes (R3): tools arrive through the barrel in index.ts.
import { err, type Result } from '../core/result.js';
import type { Tool, ToolContext } from './types.js';

export type Registry = {
  readonly list: () => readonly Tool[];
  readonly get: (name: string) => Tool | undefined;
  readonly call: (name: string, raw: unknown, ctx: ToolContext) => Promise<Result<unknown, string>>;
};

export const createRegistry = (tools: readonly Tool[]): Registry => {
  const byName = new Map(tools.map((t) => [t.name, t]));
  if (byName.size !== tools.length) throw new Error('duplicate tool name');
  return {
    list: () => tools,
    get: (name) => byName.get(name),
    call: (name, raw, ctx) => {
      const tool = byName.get(name);
      return tool ? tool.invoke(raw, ctx) : Promise.resolve(err(`unknown tool: ${name}`));
    },
  };
};
