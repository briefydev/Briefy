// The readers a forwarder hears its vendor's answers with for a quota refusal (task rows 53, 126), by name: a profile names
// one (`login-mask.ts Profile.quota`), so a forwarder made on the egress thread (scale step 2, `egress-engine.ts`) makes
// the same reader there, and what it hears of the plan's usage comes back by message.
import { usageLimitIn } from './cursor-refusal.js';
import type { QuotaKind, QuotaReader, Usage } from './login-mask.js';
import { usageReader } from './openai-usage.js';

/** The reader `kind` names, telling `usage` what it hears of a plan's usage where it reads that. */
export const quotaReaderOf = (kind: QuotaKind, usage: Usage = () => undefined): QuotaReader => (kind === 'cursor' ? usageLimitIn : usageReader(usage));
