// Source facts from the native protocol, retained before worker-event normalization.
import type { Result } from './result.js';

export type NativeTokens = { readonly inputTokens: number; readonly outputTokens: number; readonly cachedInputTokens: number; readonly cacheWriteInputTokens: number; readonly cacheKnown?: false; readonly totalTokens?: number; readonly reasoningOutputTokens?: number };
export type NativeUsageObservation = { readonly profile: string; readonly threadId: string; readonly turnId: string; readonly total: NativeTokens | null; readonly last: NativeTokens | null; readonly before: NativeTokens | null; readonly fresh: boolean; readonly mapped: boolean; readonly model: string | null; readonly reason: string };
export type NativeUsageSink = (observation: NativeUsageObservation) => Result<void, string>;
export type NativeUsageIdentity = Pick<NativeUsageObservation, 'profile' | 'threadId' | 'turnId'>;
export const NATIVE_USAGE_MODEL = 'native turn changed model; per-model attribution is unresolved';
/** The vendor ended a turn and never reported its usage: a cut turn has none to give. It is unknown and stays shown
 *  as unknown; it is not a ledger that cannot be read, so it does not hold admission (the owner, 2026-11-11). */
export const NATIVE_USAGE_UNREPORTED = 'native turn ended without a usage observation';
export const NATIVE_USAGE_BASELINE = 'native usage resumed without a known cumulative baseline';
export const NATIVE_USAGE_BOUNDARY = 'native usage crosses an unproven turn boundary';
/** A missing count or turn boundary stays unknown against its reservation, but cannot freeze later legs.
 * Identity, invalid counters and storage failures still refuse admission (18 Nov 2026, resumed native worker). */
export const unknownNativeUsage = (issue: string): boolean =>
  [NATIVE_USAGE_UNREPORTED, NATIVE_USAGE_BASELINE, NATIVE_USAGE_BOUNDARY].includes(issue);
