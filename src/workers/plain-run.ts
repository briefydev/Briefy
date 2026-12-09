// Which vendor CLI answers a line plainly for a front candidate (E165, task row 95): the Codex family's `codex exec`, a
// Claude family's `claude -p` (`print-run.ts`), on the candidate's own model. A front with no CLI of its own — a key
// to another API, a local model — has no plain run to stand beside it.
import type { Usage } from '../providers/types.js';
import { printRun } from './print-run.js';
import { codexPrintRun } from './print-run-codex.js';

/** `usage`: every token the run moved, cached and uncached apart, as the CLI itself reported it; null where it
 *  reported none (a Codex read-only run prints no usage): unknown, never zero. */
export type PlainSaid = { readonly text: string; readonly error: string; readonly usage: Usage | null };

/** The families whose plain CLI is `claude -p`. `claude-binary` is the installed CLI the chat runs in since own calls
 *  became the default (2026-11-16): left out, every question on the default chat came back "no plain CLI answers". */
const CLAUDE_FAMILIES: ReadonlySet<string> = new Set(['claude-session', 'anthropic-api', 'claude-binary']);

/** The model a plain run is told, for a front candidate: its own, or none where the candidate is an installed CLI on
 *  its own default (`claude-binary:cli`, which the chat also starts with no `--model`, `claude-chat.ts`; Codex's is
 *  `codex-native-thread:cli`). */
export const plainModel = (candidate: string): { readonly cli: 'claude' | 'codex' | null; readonly model: string } => {
  const [family = '', model = ''] = candidate.split(':');
  // `<family>:cli` is an installed CLI on its own default model: the plain run names none either.
  const own = model === 'cli' ? '' : model;
  if (family === 'codex-thread') return { cli: 'codex', model };
  if (family === 'codex-native-thread') return { cli: 'codex', model: own };
  if (!CLAUDE_FAMILIES.has(family)) return { cli: null, model };
  return { cli: 'claude', model: family === 'claude-binary' ? own : model };
};

const summed = (usages: readonly Usage[]): Usage | null =>
  usages.length === 0 ? null : usages.reduce((t, u) => ({ input: t.input + u.input, output: t.output + u.output, cacheRead: t.cacheRead + u.cacheRead, cacheWrite: t.cacheWrite + u.cacheWrite }));

export const plainRun = async (o: { readonly cwd: string; readonly line: string; readonly candidate: string; readonly timeoutMs: number }): Promise<PlainSaid> => {
  const { cli, model } = plainModel(o.candidate);
  if (cli === null) return { text: '', error: `no plain CLI answers for ${o.candidate.split(':')[0] ?? ''}`, usage: null };
  const usages: Usage[] = [];
  const onUsage = (said: readonly Usage[]): void => { usages.push(...said); };
  if (cli === 'codex') {
    const said = await codexPrintRun({ cwd: o.cwd, line: o.line, model, timeoutMs: o.timeoutMs, onUsage });
    return { text: said.text, error: said.error, usage: summed(usages) };
  }
  const said = await printRun({ cwd: o.cwd, line: o.line, model, timeoutMs: o.timeoutMs, ephemeral: true, onUsage });
  return { text: said.text ?? '', error: said.error, usage: summed(usages) };
};
