// The pass (relay cost, 2026-10-04): the relay Briefy hosts carries a phone's stream and calls for Briefy Pro only.
// A pass is `<payload>.<sig>`: the payload base64url JSON `{v:1, d:<daemon id>, exp:<unix ms>}`, the signature an
// ECDSA P-256 / SHA-256 one over the payload's letters, raw r‖s, base64url — signed by a key the relay trusts, whose
// public half is the Worker's `PASS_KEY`. Unset, as on `briefy relay` and on a relay you deploy yourself, nothing is
// checked. WebCrypto alone, as in `core/seal.ts`, so the Worker runs it as bun does.
import { z } from 'zod';
import { attempt } from '../core/result.js';
import { fromBase64Url } from '../core/seal.js';

/** What a phone without a pass reads. */
export const PASS_NEEDED = 'Briefy Pro needed';

/** What the page says on a relay that checks passes: a browser carries none. */
export const PASS_PAGE = 'The relay Briefy hosts opens to Briefy Pro on iPhone. For this page in a browser, run `briefy relay`, or deploy a relay of your own (relay/README.md).';

/** The header a phone's pass rides in. */
export const PASS_HEADER = 'x-briefy-pass';

const payloadSchema = z.object({ v: z.literal(1), d: z.string(), exp: z.number() });
type Payload = z.infer<typeof payloadSchema>;

/** Passes verified in this isolate, by their letters; each goes at its exp. Bounded: past this the oldest goes. */
const CACHE_MAX = 1_000;

/** A pass's payload, read, if its signature is the key's. */
const verified = async (key: Promise<CryptoKey>, pass: string): Promise<Payload | null> => {
  const [payload = '', sig = '', ...rest] = pass.split('.');
  if (payload === '' || sig === '' || rest.length > 0) return null;
  const read = attempt((): unknown => JSON.parse(new TextDecoder().decode(fromBase64Url(payload))));
  const parsed = payloadSchema.safeParse(read.ok ? read.value : null);
  const signature = attempt(() => fromBase64Url(sig));
  if (!parsed.success || !signature.ok) return null;
  const good = await key.then((k) => crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, signature.value, new TextEncoder().encode(payload))).catch(() => false);
  return good ? parsed.data : null;
};

/** The check for one `PASS_KEY`: whether a pass lets a phone reach daemon `id` now. */
export const passCheck = (spki: string, now: () => number = Date.now): ((pass: string, id: string) => Promise<boolean>) => {
  // A key that does not import refuses every pass: a relay set to check is never open by mistake.
  const key = Promise.resolve().then(() => crypto.subtle.importKey('spki', fromBase64Url(spki), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']));
  // Its failure is each check's to read: a request with no pass reads none, and it went up as a rejection unhandled.
  key.catch(() => undefined);
  const known = new Map<string, Payload>();
  return async (pass, id) => {
    const payload = known.get(pass) ?? (await verified(key, pass));
    if (payload === null || payload.exp <= now()) {
      known.delete(pass);
      return false;
    }
    if (!known.has(pass)) {
      known.set(pass, payload);
      for (const old of known.keys()) {
        if (known.size <= CACHE_MAX) break;
        known.delete(old);
      }
    }
    return payload.d === id;
  };
};

let checking: { readonly spki: string; readonly check: ReturnType<typeof passCheck> } | null = null;

/** What the Worker answers a phone's request before its object is reached — `PASS_NEEDED`, or on the page
 *  `PASS_PAGE` — or null to let it on: always null with no `PASS_KEY`. One check per key in the isolate, so a pass
 *  verified once is read from memory until its exp. */
export const passRefusal = async (spki: string | undefined, id: string, what: string, pass: string | null): Promise<string | null> => {
  if (spki === undefined || spki === '') return null;
  if (checking?.spki !== spki) checking = { spki, check: passCheck(spki) };
  if (pass !== null && (await checking.check(pass, id))) return null;
  return what === '' ? PASS_PAGE : PASS_NEEDED;
};
