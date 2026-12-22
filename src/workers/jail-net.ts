// The jail's network on macOS (seatbelt), by `Net`: what a jailed process may reach — loopback, the resolver, https
// alone, or https only through the daemon's proxy — and, for a jail held to its doors (scale step 2), every port of
// Briefy's reserved block but its own shut (`env.ts DOORS`): whatever loopback it reaches, no other worker's proxy port
// is in it. Its checks, which run the code it wrote unread, name no door at all (`jail.ts forChecks`). Moved out of
// `jail.ts` whole.
import { DOORS } from './env.js';
import type { Net } from './jail.js';

const HTTPS_PORT = 443;
/** Where a process resolves a name on macOS: libuv's getaddrinfo speaks to mDNSResponder over this socket (curl
 *  takes the mach route, which is why it worked and the vendor CLI hung for two minutes). The one unix socket a
 *  networked worker may reach; Briefy's own socket stays refused (the spike proved both). */
const RESOLVER_SOCKET = '/private/var/run/mDNSResponder';

export const sbString = (path: string): string => `"${path.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
/** A profile's filters for each path and what lies under it, or for each path alone. */
export const subpaths = (dirs: readonly string[]): string => dirs.map((d) => `(subpath ${sbString(d)})`).join(' ');
export const literals = (paths: readonly string[]): string => paths.map((p) => `(literal ${sbString(p)})`).join(' ');

/** `(allow network* (local ip "localhost:*"))` was every outbound connection there is — measured by the R20
 *  review: the loopback profile fetched example.com. Inbound and bind on localhost, outbound to localhost, and
 *  the resolver socket: that is loopback. */
/** **A jail with a way out verifies the TLS it speaks**: macOS checks a server's certificate against trust settings the
 *  keychain's server holds, so a process with https and no `com.apple.SecurityServer` cannot finish a handshake — the
 *  second CLI's 0.157 said "account/read failed … workspace routing discovery failed" and quit, in every room (seen
 *  live 2026-09-30; its own sandbox allows the same service for network). Only where the jail has a way out: a jail
 *  with none keeps the keychain's server shut. */
const TLS_SERVICE = `(allow mach-lookup (global-name ${sbString('com.apple.SecurityServer')}))`;

/** Whether a jail that names no doors of its own is shut to all of them: said once, at boot (`scale.pinLocal`). A jail
 *  the pool makes names its own (`pool-room.ts proxyOf`); one made elsewhere — a checkout's, an install's — names none,
 *  and runs the code a worker wrote all the same. A process that never says (the room holder) shuts none. A check's is
 *  shut to all of them whatever is said here: it names the empty list (`jail.ts forChecks`). */
let shutByDefault = false;
export const useDoors = (o: { readonly shut: boolean }): void => {
  shutByDefault = o.shut;
};

/** Every port of Briefy's doors but `doors`, denied: later rules win, so these close what `localhost:*` opened. */
const doorsShut = (named: readonly number[] | undefined): readonly string[] => {
  const doors = named ?? (shutByDefault ? [] : undefined);
  return doors === undefined ? [] : Array.from({ length: DOORS.last - DOORS.first + 1 }, (_, i) => DOORS.first + i).filter((port) => !doors.includes(port)).map((port) => `(deny network-outbound (remote ip "localhost:${String(port)}"))`);
};

export const sbNet = (net: Net, doors?: readonly number[]): readonly string[] => {
  const local = ['(allow network-inbound (local ip "localhost:*"))', '(allow network-bind (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))'];
  const loopback = [...local, `(allow network-outbound (remote unix-socket (path-literal ${sbString(RESOLVER_SOCKET)})))`];
  switch (net) {
    case 'none':
      return ['(deny network*)'];
    case 'local':
      return ['(deny network*)', ...local, ...doorsShut(doors)];
    case 'loopback':
      return ['(deny network*)', ...loopback, ...doorsShut(doors)];
    case 'proxied':
      return ['(deny network*)', ...loopback, TLS_SERVICE, ...doorsShut(doors)];
    case 'https':
      return ['(deny network*)', ...loopback, `(allow network-outbound (remote ip "*:${String(HTTPS_PORT)}"))`, TLS_SERVICE, ...doorsShut(doors)];
  }
};

