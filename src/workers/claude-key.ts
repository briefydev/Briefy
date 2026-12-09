// **Claude Code on your key** (task row 126; the owner: "Claude Code agents running on your key"). A worker of Claude Code's
// whole harness — its tools, its prompt — whose calls bill your Claude API key, so a Max plan's monthly API credit pays for
// them: "API credits cover `claude -p` and the Claude Agent SDK when you run them yourself with an API key from your linked
// Claude Console organization", and not "Interactive Claude Code in the terminal" (support.claude.com/en/articles/17154008,
// read 2026-10-10) — so a terminal you open on one of these workers runs on your plan's sign-in, as a room does.
//
// Anthropic's own way to give the CLI a key it never holds: "set `ANTHROPIC_BASE_URL` to route model calls through a proxy
// that injects the key outside the container" (code.claude.com/docs/en/agent-sdk/hosting). So the CLI holds a placeholder
// and the daemon's forwarder (`login-mask.ts`) puts your key in at each call: read live, so a key switched off stops the
// next call. Measured on Claude Code 2.1.296 against a stand-in (2026-10-10): `-p` on the placeholder made one call, `POST
// /v1/messages?beta=true`, the placeholder in `x-api-key`, no `authorization`, no OAuth beta — with no sign-in of yours in
// reach, it has none to send — and the forwarder refuses a call that carries one: no Claude.ai credential ever passes
// through Briefy ("developers may not collect, store, or intermediate Claude.ai credentials", code.claude.com/docs/en/
// legal-and-compliance). Run whole the same day — this worker, its forwarder, Anthropic's API, on a key made up to be
// refused — one `POST /v1/messages` reached the API and came back 401, "Invalid API key"; the CLI's `HEAD /api/hello`,
// which carries no key, is refused here, and its turn goes on.
import { keyNow } from '../providers/keys.js';
import { createLoginMask } from './egress-link.js';
import { anthropicKeyForwarder, type Profile } from './login-mask.js';

/** What the forwarder serves: Anthropic's model calls alone, your key in `x-api-key`, and no call that carries a sign-in. */
export const claudeKeyProfile = (): Profile => ({ ...anthropicKeyForwarder(), refuses: ['authorization'] });

/** The daemon's one forwarder for Claude Code on your key. */
const claudeKeyMasks = createLoginMask(claudeKeyProfile());

/** The forwarder listening: awaited at boot, before the first worker on your key is warmed. */
export const claudeKeyReady = (): Promise<void> => claudeKeyMasks.ready();

/** What a Claude Code on your key is started with — the placeholder, and where its calls go — and what lets them go. Null
 *  where the forwarder is not listening: no worker on your key, closed. */
export const claudeOnKey = (who: string): { readonly env: Readonly<Record<string, string>>; readonly forget: () => void } | null => {
  const masked = claudeKeyMasks.mask(() => Promise.resolve(keyNow('anthropic')), { who, source: 'your Claude API key' });
  return masked === null ? null : { env: { ANTHROPIC_API_KEY: masked.placeholder, ANTHROPIC_BASE_URL: masked.url }, forget: masked.forget };
};
