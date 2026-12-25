// The jail's proxy and the login forwarders, as one engine (scale step 2, design §4.1: "egress: the proxy and the
// forwarders" on a thread of their own). A worker's model traffic went through the daemon's own loop, so every hold of
// that loop held every worker's stream: S6 on the real proxy and forwarder, main frozen 3 × 1.5 s, round trips p99
// 1,475–1,483 ms on the loop and 0.7–4.4 ms on a Worker (`notes/scale-build/s2-probes`). The engine runs on the egress
// thread (`egress-thread.ts`), or — the thread switched off (`scale.egressThread`), or lost — in the daemon itself
// (`egress-link.ts`), told the same things either way.
//
// What it holds is the daemon's to say, by message: each proxy and its workers' passwords, each forwarder and its
// placeholders and their rooms' authorities. What only the daemon knows it asks for: whether a host off the list, or
// any host on a strict proxy, may be reached (the card is the daemon's), and the real token behind a placeholder — read
// at a call, kept here at most `tokenMs` (on the thread, the minute a login's renewal already took to reach a room,
// `PTY.maskTokenMs`), and dropped at once when a key changes (`stale`). A token stays in this one process: a thread is
// not another process (design §4.7). What it sees it tells: each placeholder's use, a refused call, a plan's usage, a
// quota refusal for a room.
import { createEgress, onList, type Egress, type EgressAsk, type EgressRules } from './egress.js';
import { doorRefused } from './env.js';
import { doorFor, localLoginMask, type Holder, type Lease, type LoginMask, type Masked, type Profile, type RealToken } from './login-mask.js';
import type { Door } from './login-mask-tls.js';
import { authorityFrom, type Sealed } from './room-authority.js';
import { codeHostDoor } from './code-host-door.js';

/** A forwarder's profile as it crosses to the thread: values alone. What a profile holds as a function stays with the
 *  daemon — the placeholder's shape, the words for a login it lacks, what a refused call is told to, a plan's usage —
 *  and a door reaches its vendor's own hosts (`reach` is a test's, and the daemon's own engine's). */
export type WireProfile = Omit<Profile, 'placeholder' | 'unsigned' | 'witness' | 'usage' | 'door'> & { readonly door?: Door };

/** What the engine is told. Each proxy and forwarder by the daemon's number for it; `port`, the one it had before, or 0. */
export type ToEngine =
  | { readonly t: 'proxy'; readonly id: number; readonly rules: EgressRules; readonly port: number; /** The code-host door's authority (`code-host-door.ts`); null or absent, no door. */ readonly codeHosts?: Sealed | null }
  | { readonly t: 'admit'; readonly id: number; readonly workerId: string; readonly password: string }
  | { readonly t: 'close'; readonly id: number }
  | { readonly t: 'own'; readonly id: number; readonly owner: string | null; readonly port: number }
  | { readonly t: 'bind'; readonly id: number; readonly port: number; readonly owner: string }
  | { readonly t: 'release'; readonly id: number; readonly owner: string }
  | { readonly t: 'forwarder'; readonly id: number; readonly profile: WireProfile; readonly port: number }
  | { readonly t: 'mask'; readonly id: number; readonly placeholder: string; readonly holder: Holder; readonly authority: Sealed | null }
  | { readonly t: 'forget'; readonly id: number; readonly placeholder: string }
  | { readonly t: 'revoke'; readonly id: number; readonly who: readonly string[] }
  | { readonly t: 'answer'; readonly q: number; readonly allowed: boolean | null }
  | { readonly t: 'token'; readonly q: number; readonly token: string | null; readonly unsigned: string }
  | { readonly t: 'stale' };

/** What the engine tells: a listener's port, a question for the daemon (`q`), and what it saw. */
export type FromEngine =
  | { readonly t: 'listening'; readonly id: number; readonly port: number }
  | { readonly t: 'owned'; readonly id: number; readonly owner: string | null; readonly port: number }
  | { readonly t: 'ask'; readonly q: number; readonly id: number; readonly ask: EgressAsk }
  | { readonly t: 'need'; readonly q: number; readonly id: number; readonly placeholder: string; readonly turnedAway: string | null }
  | { readonly t: 'lease'; readonly id: number; readonly placeholder: string; readonly lease: Lease }
  | { readonly t: 'witness'; readonly id: number; readonly call: { readonly method: string; readonly path: string; readonly outcome: string } }
  | { readonly t: 'usage'; readonly id: number; readonly status: 'rejected' | 'allowed' }
  | { readonly t: 'heard'; readonly id: number; readonly placeholder: string; readonly words: string }
  /** The thread's walks found Briefy's block of doors full (who holds it), or got a door again (null): `env.ts doorBlock`. */
  | { readonly t: 'doors'; readonly holders: string | null };

/** What makes or changes a listener: told before any call reaches it. */
type Made = Extract<ToEngine, { readonly t: 'proxy' | 'admit' | 'close' | 'forwarder' | 'mask' }>;
const isMade = (m: ToEngine): m is Made => m.t === 'proxy' || m.t === 'admit' || m.t === 'close' || m.t === 'forwarder' || m.t === 'mask';
/** What gives a worker a port of its own. */
type Owned = Extract<ToEngine, { readonly t: 'own' | 'bind' | 'release' }>;
const isOwned = (m: ToEngine): m is Owned => m.t === 'own' || m.t === 'bind' || m.t === 'release';

/** A forwarder here: the forwarder itself, each room's placeholder, and the words for a login it lacks, as last told. */
type Held = { readonly mask: LoginMask; readonly masked: Map<string, Masked>; unsigned: string };

export type Engine = { readonly handle: (m: ToEngine) => void };

/** The engine, telling `tell` what it sees and asks. `tokenMs`: how long a real token is kept before it is asked for
 *  again (0, at every call, as a forwarder in the daemon reads it). */
export const egressEngine = (tell: (m: FromEngine) => void, o: { readonly tokenMs: number }): Engine => {
  const proxies = new Map<number, Egress>();
  const forwarders = new Map<number, Held>();
  const answers = new Map<number, (allowed: boolean | null) => void>();
  const tokens = new Map<number, (got: { readonly token: string | null; readonly unsigned: string }) => void>();
  const kept = new Map<string, { readonly token: string | null; readonly at: number }>();
  let next = 0;
  /** A question for the daemon, its answer awaited in `into` under the question's number. */
  const ask = <A>(into: Map<number, (a: A) => void>, question: (q: number) => FromEngine): Promise<A> =>
    new Promise((resolve) => {
      next += 1;
      into.set(next, resolve);
      tell(question(next));
    });
  /** The policy on the thread: the list here — still told to the daemon, which records each first reach of it, and never
   *  waited on — and any other host the daemon's to say. On a strict proxy every host is, the list's too. */
  const policyOf = (id: number, { strict = false }: EgressRules) => async (at: EgressAsk): Promise<boolean | null> => {
    const said = ask(answers, (q) => ({ t: 'ask', q, id, ask: at }));
    return (!strict && onList(at.host, at.port, at.tunnel)) || (await said);
  };
  /** The real token behind a placeholder: kept `tokenMs`, unless its vendor just turned it away. */
  const realOf = (id: number, held: Held, placeholder: string): RealToken => async (turnedAway) => {
    const had = kept.get(placeholder);
    if (had !== undefined && had.token !== turnedAway && Date.now() - had.at < o.tokenMs) return had.token;
    const got = await ask(tokens, (q) => ({ t: 'need', q, id, placeholder, turnedAway: turnedAway ?? null }));
    held.unsigned = got.unsigned;
    if (o.tokenMs > 0) kept.set(placeholder, { token: got.token, at: Date.now() });
    return got.token;
  };
  // A door refused is said and told as port 0, a listener shut: the daemon never waits on it for ever. It is walked
  // again, and the port a freed door gives it told as well (`env.ts doorAgain`), never port 0 for good.
  const listened = (id: number, port: Promise<number>, bound: () => Promise<number>): void => {
    void port.catch(doorRefused()).then(async (at) => {
      tell({ t: 'listening', id, port: at });
      const again = at > 0 ? 0 : await bound();
      if (again > 0) tell({ t: 'listening', id, port: again });
    });
  };
  const forwarder = (id: number, wire: WireProfile, port: number): void => {
    const held: Held = { mask: localLoginMask({ ...wire, unsigned: () => held.unsigned, witness: (call) => { tell({ t: 'witness', id, call }); }, usage: (status) => { tell({ t: 'usage', id, status }); } }, (placeholder, lease) => { tell({ t: 'lease', id, placeholder, lease }); }), masked: new Map(), unsigned: '' };
    forwarders.set(id, held);
    listened(id, held.mask.ready(port).then(() => held.mask.port()), held.mask.bound);
  };
  const mask = (m: Extract<ToEngine, { readonly t: 'mask' }>): void => {
    const held = forwarders.get(m.id);
    const masked = held?.mask.mask(realOf(m.id, held, m.placeholder), m.holder, { placeholder: m.placeholder, authority: m.authority === null ? null : authorityFrom(m.authority) });
    if (held === undefined || masked === null || masked === undefined) return;
    held.masked.set(m.placeholder, masked);
    masked.heard?.((words) => {
      tell({ t: 'heard', id: m.id, placeholder: m.placeholder, words });
    });
  };
  const proxy = (m: Extract<ToEngine, { readonly t: 'proxy' }>): void => {
    const codeHosts = m.codeHosts === undefined || m.codeHosts === null ? null : codeHostDoor(authorityFrom(m.codeHosts));
    const egress = createEgress(policyOf(m.id, m.rules), codeHosts === null ? undefined : (host, who) => doorFor(host, who) ?? codeHosts(host), m.rules, m.port);
    proxies.set(m.id, egress);
    listened(m.id, egress.listening?.() ?? Promise.resolve(egress.port()), egress.bound ?? (() => Promise.resolve(0)));
  };
  const close = (id: number): void => {
    proxies.get(id)?.close?.();
    proxies.delete(id);
  };
  const forget = (m: Extract<ToEngine, { readonly t: 'forget' }>): void => {
    const held = forwarders.get(m.id);
    held?.masked.get(m.placeholder)?.forget();
    held?.masked.delete(m.placeholder);
    kept.delete(m.placeholder);
  };
  const revoke = (m: Extract<ToEngine, { readonly t: 'revoke' }>): void => {
    forwarders.get(m.id)?.mask.revoke(m.who);
    kept.clear();
  };
  /** An answer to one of the engine's questions, handed to whoever waits on it. */
  const answered = <A>(into: Map<number, (a: A) => void>, q: number, a: A): void => {
    into.get(q)?.(a);
    into.delete(q);
  };
  const made = (m: Made): void => {
    switch (m.t) {
      case 'proxy':
        proxy(m);
        return;
      case 'admit':
        proxies.get(m.id)?.admit?.(m.workerId, m.password);
        return;
      case 'close':
        close(m.id);
        return;
      case 'forwarder':
        forwarder(m.id, m.profile, m.port);
        return;
      case 'mask':
        mask(m);
    }
  };
  const settled = (m: Exclude<ToEngine, Made | Owned>): void => {
    switch (m.t) {
      case 'forget':
        forget(m);
        return;
      case 'revoke':
        revoke(m);
        return;
      case 'stale':
        kept.clear();
        return;
      case 'answer':
        answered(answers, m.q, m.allowed);
        return;
      case 'token':
        answered(tokens, m.q, m);
    }
  };
  const owned = (m: Owned): void => {
    const egress = proxies.get(m.id);
    switch (m.t) {
      case 'own':
        void egress?.own?.(m.owner, m.port).then((port) => {
          tell({ t: 'owned', id: m.id, owner: m.owner, port });
        });
        return;
      case 'bind':
        egress?.bind?.(m.port, m.owner);
        return;
      case 'release':
        egress?.release?.(m.owner);
    }
  };
  const handle = (m: ToEngine): void => {
    if (isMade(m)) made(m);
    else if (isOwned(m)) owned(m);
    else settled(m);
  };
  return { handle };
};
