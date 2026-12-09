// The worker a screen names. It comes from the adapter list rather than a string in a screen module, because a
// vendor's own name belongs to `src/workers` and nowhere else (R18).
import { ADAPTER_IDS } from '../../workers/adapter.js';

/** The first adapter in the daemon's order — the one the spec's screens have on task #12. */
export const ADAPTER: string = ADAPTER_IDS[0] ?? '';
