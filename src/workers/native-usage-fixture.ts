// Source snapshots shared by persistence and transport accounting regressions.
import type { NativeTokens, NativeUsageObservation } from '../core/native-usage.js';

const OUTPUT_DIVISOR = 10;
const CACHE_DIVISOR = 2;
const LAST_INPUT = 100;
export const nativeTokens = (input: number): NativeTokens => ({ inputTokens: input, outputTokens: input / OUTPUT_DIVISOR, cachedInputTokens: input / CACHE_DIVISOR, cacheWriteInputTokens: 0 });
export const nativeObservation = (input: number, over: Partial<NativeUsageObservation> = {}): NativeUsageObservation => ({ profile: '/canonical/native', threadId: 'thread-1', turnId: 'turn-1', total: nativeTokens(input), last: nativeTokens(LAST_INPUT), before: nativeTokens(0), fresh: true, mapped: true, askedModel: 'model-1', reason: '', ...over });
