// S66 on every front path: a turn whose answer has no words ends with words that say what it ran and what is left
// (`harness/turn.ts told`), however many rounds its calls took. Here, not beside turn.ts: the paths are named by their vendor
// ids, which only this folder may hold (R18).
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { askingPermits, createDispatcher } from '../harness/dispatch.js';
import { runTurn } from '../harness/turn.js';
import { toolCtx } from '../tools/fixture.js';
import { tools } from '../tools/index.js';
import { EMPTY_USAGE, type Provider, type StreamEvent } from './types.js';

/** Each front path as `providers/front.ts` ranks it: the API key path, the plan session, Codex's thread, a local model
 *  (Ollama, spoken in the OpenAI shape). */
const PATHS = [
  ['anthropic-api', 'anthropic'],
  ['claude-session', 'claude-session'],
  ['codex-thread', 'codex-thread'],
  ['ollama (a local model)', 'openai'],
] as const satisfies readonly (readonly [string, Provider['id']])[];
const MODES = ['dispatch', 'managed', 'none'] as const satisfies readonly Provider['toolMode'][];

const ENDED: StreamEvent = { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: null };

/** One turn on `id` in `toolMode`, its model at its worst there: calling `recall` for eight rounds where Briefy runs
 *  the tools, then saying nothing; running it itself and saying nothing where the vendor loop does; saying nothing where
 *  there are none. */
const worst = async (id: Provider['id'], toolMode: Provider['toolMode']): Promise<{ readonly text: string; readonly events: readonly Stamped[] }> => {
  const base = toolCtx();
  const events: Stamped[] = [];
  base.bus.subscribe((e) => events.push(e));
  const registry = tools();
  const dispatcher = createDispatcher({ registry, bus: base.bus, permits: askingPermits, context: () => base });
  let round = 0;
  const stream = async function* (): AsyncGenerator<StreamEvent> {
    round += 1;
    if (toolMode === 'dispatch' && round <= 8) yield { type: 'tool_call', call: { id: `c${String(round)}`, name: 'recall', input: { query: 'node' } } };
    if (toolMode === 'managed') await dispatcher.call(`m${String(round)}`, 'recall', { query: 'node' });
    yield ENDED;
  };
  const provider: Provider = { id, toolMode, keepsHistory: toolMode !== 'dispatch', stream, close: () => Promise.resolve() };
  const r = await runTurn({ turnId: 't1', kind: 'chat', input: 'which node?', provider, request: { model: 'm', prefix: '', tools: registry.list(), maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus: base.bus });
  return { text: r.ok ? r.value.text : r.error, events };
};

const WORDS: Readonly<Record<Provider['toolMode'], string>> = {
  dispatch: 'The answer came back with no words. Ran: recall ×8. Left: the answer itself, from what ran. Say “go on” to carry it on.',
  managed: 'The answer came back with no words. Ran: recall. Left: the answer itself, from what ran. Say “go on” to carry it on.',
  none: 'The answer came back with no words. Ran: no tool. Left: the answer itself, from what ran. Say “go on” to carry it on.',
};

describe('every front path ends a turn with words, whatever its toolMode (S66)', () => {
  for (const [path, id] of PATHS) {
    for (const toolMode of MODES) {
      it(`${path}, toolMode ${toolMode}`, async () => {
        const { text, events } = await worst(id, toolMode);
        expect(text).toBe(WORDS[toolMode]);
        expect(events.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : [])).join('')).toBe(text);
        expect(events.at(-1)?.type).toBe('turn.done');
      });
    }
  }
});
