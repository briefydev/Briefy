// Test-only: a model's two recording calls, between its streamed answer and the turn's normal completion.
import { EMPTY_USAGE } from '../providers/types.js';
import type { TestHarness } from '../harness/fixture.js';
import { toolCtx } from './fixture.js';
import { recordDuringTurn } from './turn-records.js';
import type { ToolContext } from './types.js';

export const recordingChat = (h: TestHarness, input: string, said: string, turnId = 't1'): { readonly ctx: ToolContext; readonly finish: (failed?: boolean) => void } => {
  const controller = new AbortController();
  const end = recordDuringTurn(h.bus, turnId, controller.signal);
  const base = toolCtx('', h);
  const ctx = { ...base, turnId, tasks: { ...base.tasks, ownCalls: () => true }, signal: controller.signal };
  h.bus.emit({ type: 'turn.started', turnId, kind: 'chat', input });
  h.bus.emit({ type: 'turn.delta', turnId, text: said });
  return { ctx, finish: (failed) => {
    h.bus.emit(failed === true ? { type: 'turn.error', turnId, message: 'cancelled' } : { type: 'turn.done', turnId, usage: EMPTY_USAGE, ttftMs: 0, totalMs: 0 });
    controller.abort();
    end();
  } };
};
