// The daemon's half of the egress thread (scale step 2; the engine and the thread: `egress-engine.ts`,
// `egress-thread.ts`). Each repo's proxy (`harness/egress-policy.ts egressOn`) and each vendor's forwarder (the rooms',
// `openai-plan.ts`, `claude-key.ts`) is made here, and its engine runs on the thread — or, the thread switched off
// (`scale.egressThread`), in the daemon as before. What the engine holds is kept here too: each worker's password, each
// placeholder, who holds it and its authority, and each listener's port. So should the thread stop, the daemon runs the
// engine itself and tells it all of that again — each listener on the port its callers were told — as the checkpoint
// thread's work is handed back (`harness/checkpoints.ts`). The cards for a host off the list stay the daemon's, and so
// does every real token: the engine asks for one by message, and keeps it no longer than a minute (`PTY.maskTokenMs`) —
// none at all once a key changes. A revoke, or a key's change, holds on the thread from when the thread reads it — in
// the order it was told, as a rule well under a millisecond after; a call already on its way may still pass.
import { codeHostReady, codeHostSealed, codeHostTrust } from './code-host-door.js';
import { log } from '../core/log.js';
import { tryCatch } from '../core/result.js';
import { passEnded, passGiven } from '../core/secrets.js';
import { onKeysChanged } from '../providers/keys.js';
import { egressEngine, type FromEngine, type ToEngine, type WireProfile } from './egress-engine.js';
import { newPassword, NO_PASSWORD, proxyEnv, type Egress, type EgressPolicy, type EgressRules } from './egress.js';
import { authorityOf, forwarderUrl, placeholderOf, toLog, unsignedWords, type Forwarder, type Holder, type Lease, type Masked, type Profile, type RealToken } from './login-mask.js';
import { egressHub } from './egress-hub.js';
import { doorBlock } from './env.js';
import type { Sealed } from './room-authority.js';

/** A proxy as the daemon keeps it: its policy and rules, its port, the password each worker was told. */
type Proxy = { readonly policy: EgressPolicy; readonly rules: EgressRules; port: number; readonly passwords: Map<string, string>; /** Each worker's own port, and the spares ready to give: a spawn takes one at once (`portFor`), never waiting on a listen. */ readonly own: Map<string, number>; spares: number[]; asking: number };
/** A placeholder as the daemon keeps it: the real token behind it, who holds it, its authority, the room listening for a
 *  quota refusal, and its use so far as the engine last told it. */
type Held = { readonly real: RealToken; readonly holder: Holder; readonly authority: Sealed | null; readonly heard: Set<(words: string) => void>; lease: Lease };
/** A forwarder as the daemon keeps it: its profile, its port, and each placeholder; `asked`, once it was made. */
type Kept = { readonly profile: Profile; port: number; readonly held: Map<string, Held>; asked: Promise<void> | null };

/** How the engine is told a thing. */
type Say = (m: ToEngine) => void;

const proxies = new Map<number, Proxy>();
const forwarders = new Map<number, Kept>();
/** Who is told each listener's port as it listens: its proxy or forwarder, each time it is made. */
const listening = new Map<number, (port: number) => void>();
let ids = 0;
let threaded = false;
let send: Say | null = null;

/** Whether the engine runs on the thread: said once, at boot (`scale.egressThread`), before any proxy or forwarder is
 *  made — after that the engine stays where it is. A process that never says (the room holder, a test) runs it itself. */
export const useEgressThread = (o: { readonly thread: boolean }): void => {
  if (send === null) threaded = o.thread;
};

/** Every real token the engine keeps, dropped: a login renewed or switched, read again at its next call. */
export const staleTokens = (): void => {
  send?.({ t: 'stale' });
};

onKeysChanged(staleTokens);

/** A profile as the engine is told it: values alone on the thread; the daemon's own engine takes a door's stand-in too. */
const wireOf = (p: Profile): WireProfile => ({
  upstream: p.upstream,
  ...(p.carriers === undefined ? {} : { carriers: p.carriers }),
  ...(p.refuses === undefined ? {} : { refuses: p.refuses }),
  ...(p.paths === undefined ? {} : { paths: p.paths }),
  ...(p.quota === undefined ? {} : { quota: p.quota }),
  ...(p.door === undefined ? {} : { door: { hosts: p.door.hosts, permitted: p.door.permitted, ...(threaded || p.door.reach === undefined ? {} : { reach: p.door.reach }) } }),
});

/** Each proxy and forwarder the daemon holds, told to an engine made again, each on its port. */
const tellAll = (to: (m: ToEngine) => void): void => {
  for (const [id, p] of proxies) {
    to({ t: 'proxy', id, rules: p.rules, port: p.port, codeHosts: codeHostSealed() });
    for (const [workerId, password] of p.passwords) to({ t: 'admit', id, workerId, password });
    for (const [owner, port] of p.own) to({ t: 'own', id, owner, port });
    p.spares = [];
    p.asking = 0;
  }
  for (const [id, f] of forwarders) {
    if (f.asked === null) continue;
    to({ t: 'forwarder', id, profile: wireOf(f.profile), port: f.port });
    for (const [placeholder, h] of f.held) to({ t: 'mask', id, placeholder, holder: h.holder, authority: h.authority });
  }
};

/** The engine in the daemon itself. */
const inDaemon = (): Say => {
  const made = egressEngine((m) => { heard(m, say); }, { tokenMs: 0 });
  const say: Say = (m) => { made.handle(m); };
  return say;
};

/** The engine on the thread, for the daemon's life: should the thread stop, the daemon runs it, told everything again. */
const onThread = (): Say => {
  const seat = egressHub.join({
    heard: (m) => { heard(m, say); },
    lost: (why) => {
      log(`the daemon runs the jail's proxy and the login forwarders itself again: ${why}`);
      threaded = false;
      // The lost thread's walks are over: the daemon's own walk says the block from here on.
      doorBlock('egress thread', null);
      const again = inDaemon();
      send = again;
      tellAll(again);
      // Its spare ports went with it: asked of the daemon's engine, or a worker started after is told the proxy's one port.
      for (const [id, p] of proxies) refill(id, p);
    },
  });
  const say: Say = (m) => {
    seat.send({ k: seat.k, ...m });
  };
  return say;
};

const engine = (): Say => {
  send ??= threaded ? onThread() : inDaemon();
  return send;
};

/** What the engine asks or says of a listener: a port, a host off the list, a real token. */
type Asked = Extract<FromEngine, { readonly t: 'listening' | 'owned' | 'ask' | 'need' }>;
const isAsked = (m: FromEngine): m is Asked => m.t === 'listening' || m.t === 'owned' || m.t === 'ask' || m.t === 'need';

/** The spare ports each proxy keeps ready: as many spawns at once as a burst of starts makes, before the next is open. */
const SPARES = 4;

/** Whether a proxy holds each worker to a port of its own: where the config pins, and the jail is seatbelt's — under
 *  bubblewrap a jail has a loopback, and a process list, of its own. */
const pins = (p: Proxy): boolean => p.rules.pin === true && process.platform !== 'linux';

/** A proxy's spares made up again. */
const refill = (id: number, p: Proxy): void => {
  if (!pins(p)) return;
  for (; p.spares.length + p.asking < SPARES; p.asking += 1) engine()({ t: 'own', id, owner: null, port: 0 });
};

/** A spare listening, kept to give; one refused a door (port 0) is no spare. */
const spared = (m: Extract<FromEngine, { readonly t: 'owned' }>): void => {
  const p = proxies.get(m.id);
  if (p === undefined || m.owner !== null) return;
  p.asking -= 1;
  if (m.port > 0) p.spares.push(m.port);
};

/** An answer told to the engine that asked, while it is the one that runs: one made in its place numbers its questions
 *  from the start again, so the number of a lost engine's question is another question's there. */
const answer = (to: Say, m: ToEngine): void => {
  if (send === to) to(m);
};

/** Whether a worker may reach a host: the repo's policy says, and its card where it asks one — for a host on the list,
 *  which the engine has let through already unless its proxy is strict, for the record alone. A policy that fails is a no: a question left unanswered
 *  would hang its connection, and a rejection nothing handles would end the daemon (`core/crash.ts`). */
const allow = (m: Extract<FromEngine, { readonly t: 'ask' }>, to: Say): void => {
  const policy: EgressPolicy = proxies.get(m.id)?.policy ?? (() => Promise.resolve(false));
  void tryCatch(() => policy(m.ask)).then((said) => {
    if (!said.ok) log(`egress: the policy could not answer for ${m.ask.host}: ${said.error.message}`);
    answer(to, { t: 'answer', q: m.q, allowed: said.ok ? said.value : false });
  });
};

/** The real token behind a placeholder now — none for one forgotten or cut — and the words for a login it lacks. A read
 *  that fails is no token, as a policy that fails is a no (`allow`): its call is refused, never left waiting for good.
 *  Only the failure's kind is logged: its words may quote what was read. */
const lend = (m: Extract<FromEngine, { readonly t: 'need' }>, to: Say): void => {
  const f = forwarders.get(m.id);
  const real = f?.held.get(m.placeholder)?.real;
  const unsigned = f === undefined ? '' : unsignedWords(f.profile);
  void tryCatch(async () => (await real?.(m.turnedAway ?? undefined)) ?? null).then((read) => {
    if (!read.ok) log(`egress: the real token behind a placeholder could not be read (${read.error.name})`);
    answer(to, { t: 'token', q: m.q, token: read.ok ? read.value : null, unsigned });
  });
};

const asked = (m: Asked, to: Say): void => {
  switch (m.t) {
    case 'listening':
      listening.get(m.id)?.(m.port);
      return;
    case 'owned':
      spared(m);
      return;
    case 'ask':
      allow(m, to);
      return;
    case 'need':
      lend(m, to);
  }
};

/** A placeholder's use as the engine last told it. */
const used = (f: Kept, m: Extract<FromEngine, { readonly t: 'lease' }>): void => {
  const held = f.held.get(m.placeholder);
  if (held !== undefined) held.lease = m.lease;
};

/** A room's quota refusal, told to the room listening for it. */
const refusedFor = (f: Kept, m: Extract<FromEngine, { readonly t: 'heard' }>): void => {
  for (const listener of f.held.get(m.placeholder)?.heard ?? []) listener(m.words);
};

/** The thread's word on the block of doors (`env.ts doorBlock`): it names no listener. */
type Doors = Extract<FromEngine, { readonly t: 'doors' }>;

/** What the engine saw on a forwarder: a placeholder's use, a refused call, a plan's usage, a room's quota refusal. */
const seen = (m: Exclude<FromEngine, Asked | Doors>): void => {
  const f = forwarders.get(m.id);
  if (f === undefined) return;
  switch (m.t) {
    case 'lease':
      used(f, m);
      return;
    case 'witness':
      (f.profile.witness ?? toLog(f.profile.upstream.host))(m.call);
      return;
    case 'usage':
      f.profile.usage?.(m.status);
      return;
    case 'heard':
      refusedFor(f, m);
  }
};

/** The daemon's answers to what the engine asks, and what it makes of what the engine saw. */
const heard = (m: FromEngine, to: Say): void => {
  if (m.t === 'doors') doorBlock('egress thread', m.holders);
  else if (isAsked(m)) asked(m, to);
  else seen(m);
};

/** The repo's proxy for its workers (`egress.ts`), its engine wherever the daemon runs it. */
export const egressThrough = (policy: EgressPolicy, rules: EgressRules): Egress => {
  ids += 1;
  const id = ids;
  const p: Proxy = { policy, rules, port: 0, passwords: new Map(), own: new Map(), spares: [], asking: 0 };
  proxies.set(id, p);
  // Listening, and the code-host door's trust file written: a worker told this proxy can rely on both.
  const first = Promise.all([new Promise<number>((resolve) => {
    listening.set(id, (port) => {
      p.port = port;
      resolve(port);
    });
  }), codeHostReady()]).then(([port]) => port);
  engine()({ t: 'proxy', id, rules, port: 0, codeHosts: codeHostSealed() });
  refill(id, p);
  /** A worker's own port: the one it was given, or a spare given now — or, none ready, the proxy's. */
  const portFor = (workerId: string): number => {
    const had = p.own.get(workerId);
    if (had !== undefined) return had;
    const spare = p.spares.shift();
    if (spare === undefined) return p.port;
    p.own.set(workerId, spare);
    engine()({ t: 'bind', id, port: spare, owner: workerId });
    refill(id, p);
    return spare;
  };
  return {
    allows: policy,
    port: () => p.port,
    listening: () => first,
    portFor,
    // On Linux nothing of the host's loopback is in a jail but what it is told of here (`jail.ts doors`).
    doors: (workerId) => (pins(p) || process.platform === 'linux' ? [portFor(workerId), ...forwarderPorts()] : null),
    pins: () => pins(p),
    env: (workerId) => {
      const port = p.own.get(workerId) ?? p.port;
      if (!rules.tokens) return codeHostTrust(proxyEnv(workerId, NO_PASSWORD, port));
      const had = p.passwords.get(workerId);
      const password = had ?? newPassword();
      if (had === undefined) {
        p.passwords.set(workerId, password);
        passGiven(password);
        engine()({ t: 'admit', id, workerId, password });
      }
      return codeHostTrust(proxyEnv(workerId, password, port));
    },
    release: (workerId) => {
      if (!p.own.delete(workerId) && !p.passwords.has(workerId)) return;
      passEnded(p.passwords.get(workerId));
      p.passwords.delete(workerId);
      engine()({ t: 'release', id, owner: workerId });
    },
    close: () => {
      for (const password of p.passwords.values()) passEnded(password);
      proxies.delete(id);
      listening.delete(id);
      engine()({ t: 'close', id });
    },
  };
};

/** The ports every forwarder listens on: a jailed worker may reach each — a call there carries a placeholder of its own
 *  or is refused. */
export const forwarderPorts = (): readonly number[] => [...forwarders.values()].map((f) => f.port).filter((port) => port > 0);

/** A placeholder's use before any call. */
const unused = (host: string, holder: Holder): Lease => ({ ...holder, host, calls: 0, last: 0, paths: [], blocked: 0, refused: [], unsigned: 0 });

/** A forwarder for one vendor's login (`login-mask.ts`), its engine wherever the daemon runs it. */
export const createLoginMask = (profile: Profile): Forwarder => {
  ids += 1;
  const id = ids;
  const f: Kept = { profile, port: 0, held: new Map(), asked: null };
  forwarders.set(id, f);
  return {
    ready: () => {
      f.asked ??= new Promise<void>((resolve) => {
        listening.set(id, (port) => {
          f.port = port;
          resolve();
        });
        engine()({ t: 'forwarder', id, profile: wireOf(profile), port: 0 });
      });
      return f.asked;
    },
    mask: (real, holder): Masked | null => {
      if (f.port === 0) return null;
      const placeholder = placeholderOf(profile);
      const authority = authorityOf(profile, holder.who);
      const heardBy = new Set<(words: string) => void>();
      f.held.set(placeholder, { real, holder, authority: authority?.sealed ?? null, heard: heardBy, lease: unused(profile.upstream.host, holder) });
      engine()({ t: 'mask', id, placeholder, holder, authority: authority?.sealed ?? null });
      return {
        url: forwarderUrl(f.port),
        placeholder,
        ...(authority === null ? {} : { ca: authority.pem }),
        ...(profile.quota === undefined
          ? {}
          : {
              heard: (refused) => {
                heardBy.add(refused);
                return () => heardBy.delete(refused);
              },
            }),
        forget: () => {
          f.held.delete(placeholder);
          engine()({ t: 'forget', id, placeholder });
        },
      };
    },
    leases: () => [...f.held.values()].map((h) => h.lease),
    revoke: (who) => cutOn(id, f, who),
  };
};

/** The placeholders these holders hold on one forwarder, cut: refused from their next call on. How many there were. */
const cutOn = (id: number, f: Kept, who: readonly string[]): number => {
  const cut = [...f.held].filter(([, h]) => who.includes(h.holder.who)).map(([placeholder]) => placeholder);
  for (const placeholder of cut) f.held.delete(placeholder);
  if (cut.length > 0) engine()({ t: 'revoke', id, who });
  return cut.length;
};

/** Every masked login in use now, on every forwarder: what `/room keys` lists. */
export const everyLease = (): readonly Lease[] => [...forwarders.values()].flatMap((f) => [...f.held.values()].map((h) => h.lease));

/** The logins these holders hold, cut on every forwarder: how many placeholders were (`/room revoke`). */
export const revokeLeases = (who: readonly string[]): number => [...forwarders].reduce((n, [id, f]) => n + cutOn(id, f, who), 0);
