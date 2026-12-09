// **Your ChatGPT plan's usage spent, heard in OpenAI's own answer** (task row 126). A call on your plan that finds its usage
// spent is answered `subscription_sharing_usage_limit_exceeded` — a 429, or the code of a stream's `response.failed` — and
// OpenAI asks an app to "Pause new requests that use the user's ChatGPT plan and link to ChatGPT settings → Usage", and not
// to "infer a reset time from this code alone" (developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery,
// read 2026-10-10). Codex says none of it: on Codex 0.160 a 429 read "exceeded retry limit, last status: 429 Too Many
// Requests", and a stream that failed with it was sent five times more (measured against a stand-in that day). So the
// daemon's forwarder reads each answer as it passes (`login-mask.ts QuotaReader`) and says what it heard: spent, and — after
// that — answered again. Codex asks for no compression, so the answer passes as plain text.
import type { Hearing, QuotaReader } from './login-mask.js';

const SPENT = Buffer.from('subscription_sharing_usage_limit_exceeded');
const OK_FROM = 200;
const OK_BELOW = 300;

/** The reader: `heard` is told when the plan's usage is spent, and when, after that, a call on it is answered again. */
export const usageReader = (heard: (status: 'rejected' | 'allowed') => void): QuotaReader => {
  let spent = false;
  return (answer) => {
    // The code may be cut between two chunks: the end of the one before is read again with the next.
    let tail = Buffer.alloc(0);
    let found = false;
    const hearing: Hearing = {
      chunk: (bytes) => {
        if (found) return;
        const seen = Buffer.concat([tail, bytes]);
        found = seen.includes(SPENT);
        tail = seen.subarray(Math.max(0, seen.length - SPENT.length + 1));
      },
      end: () => {
        const status = answer.statusCode ?? 0;
        if (found) {
          spent = true;
          heard('rejected');
          return 'usage limit reached';
        }
        if (spent && status >= OK_FROM && status < OK_BELOW) {
          spent = false;
          heard('allowed');
        }
        return null;
      },
    };
    return hearing;
  };
};
