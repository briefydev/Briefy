// The jail's network on macOS (seatbelt), by `Net`: what a jailed process may reach — loopback, the resolver, https
// alone, or https only through the daemon's proxy — and, for a jail held to its doors (scale step 2), every port of
// Briefy's reserved block but its own shut (`env.ts DOORS`): whatever loopback it reaches, no other worker's proxy port
// is in it. Its checks, which run the code it wrote unread, name no door at all (`jail.ts forChecks`). Moved out of
// `jail.ts` whole.
import { DOORS } from './env.js';
import type { Jail, JailSpec, Net } from './jail.js';

const HTTPS_PORT = 443;
/** Where a process resolves a name on macOS: libuv's getaddrinfo speaks to mDNSResponder over this socket (curl
 *  takes the mach route, which is why it worked and the vendor CLI hung for two minutes). The one unix socket a
 *  networked worker may reach; Briefy's own socket stays refused (the spike proved both). */
export const RESOLVER_SOCKET = '/private/var/run/mDNSResponder';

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

/** What a check's refused connections are marked with in the system log: the door of its run (`check-direct.ts`). */
export const directMark = (door: number): string => `briefy-check-door:${String(door)}:`;
/** The mark's line, for a run of a check: the same refusal once more, as the last rule that fits gives the record its words. */
const marked = (doors: readonly number[] | undefined): readonly string[] => (doors?.length === 1 ? doors.map((door) => `(deny network* (with message ${sbString(directMark(door))}))`) : []);

/** `verifies`: a check's run whose door lets something through (`check-door.ts`), which verifies the TLS it speaks. */
export const sbNet = (net: Net, doors?: readonly number[], verifies = false): readonly string[] => {
  const local = ['(allow network-inbound (local ip "localhost:*"))', '(allow network-bind (local ip "localhost:*"))', '(allow network-outbound (remote ip "localhost:*"))'];
  const loopback = [...local, `(allow network-outbound (remote unix-socket (path-literal ${sbString(RESOLVER_SOCKET)})))`];
  switch (net) {
    case 'none':
      return ['(deny network*)'];
    case 'local':
      return ['(deny network*)', ...marked(doors), ...local, ...(verifies ? [TLS_SERVICE] : []), ...doorsShut(doors)];
    case 'loopback':
      return ['(deny network*)', ...loopback, ...doorsShut(doors)];
    case 'proxied':
      return ['(deny network*)', ...loopback, TLS_SERVICE, ...doorsShut(doors)];
    case 'https':
      return ['(deny network*)', ...loopback, `(allow network-outbound (remote ip "*:${String(HTTPS_PORT)}"))`, TLS_SERVICE, ...doorsShut(doors)];
  }
};


/** Whether a jail is a check's: localhost, and none of Briefy's doors (`jail.ts forChecks`). */
export const noDoor = (s: Pick<JailSpec, 'net' | 'doors'>): boolean => s.net === 'local' && s.doors?.length === 0;
/** One run of a check on its door: the door, whether it may let something through, and the work whose installs it sees. */
export type Through<T> = (door: number, open: boolean, installs?: string) => T;
/** A check's commands, each able to be wrapped again with the one door its run is given (`check-door.ts`): `opened` is
 *  the same jail with that door. Any other jail's, and one with no confinement, as they are. */
export const checkWrap = (s: Pick<JailSpec, 'net' | 'doors' | 'backend'>, plain: Jail['wrap'], opened: Through<Jail['wrap']>): Jail['wrap'] =>
  !noDoor(s) || s.backend === 'off' ? plain : (file, args) => ({ ...plain(file, args), through: (...door) => opened(...door)(file, args) });

/** The host's ports carried into a namespace: a proxied jail's proxy and its doors, or the door of one check's run. */
export const carriedIn = (s: Pick<JailSpec, 'net' | 'doors' | 'proxy'>): readonly number[] => {
  if (s.net === 'local') return s.doors ?? [];
  return s.net === 'proxied' && s.proxy !== undefined && s.proxy > 0 ? [s.proxy, ...(s.doors ?? [])] : [];
};
/** Whether a jail starts a forwarder inside it, on Briefy's own program (`jail.ts HOLD`): on bubblewrap alone, where a port
 *  is carried in, or a `run` task's out. */
export const forwards = (s: Pick<JailSpec, 'backend' | 'net' | 'doors' | 'proxy' | 'port'>): boolean =>
  s.backend === 'bwrap' && ((s.net === 'loopback' && s.port !== undefined) || carriedIn(s).length > 0);
