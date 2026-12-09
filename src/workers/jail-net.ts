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

/** **What a program with a window or sound needs, and no more** (measured 2026-12-01 from the sandbox's own denials, on
 *  macOS: `soffice --headless --convert-to pdf` aborted without the window server, launch services' check-in and the
 *  HIServices helper; `ffplay` drew and played with the GPU and audio clients added, and the per-user cache folder
 *  written — `harness/shell.ts shellJail`). Left out: Apple Events (driving
 *  another app), the clipboard, the network's configuration, and every network rule — the jail's own stand. Launch
 *  services is looked up but cannot open an app from here (`open -a Calculator` answered -54). LibreOffice's own pipe
 *  (`OSL_PIPE_…` in /tmp) is bound, never connected to: another office's pipe is not reached. */
const DESK_SERVICES: readonly string[] = [
  'com.apple.windowserver.active', 'com.apple.windowmanager.server', 'com.apple.window_proxies', 'com.apple.CARenderServer',
  'com.apple.hiservices-xpcservice', 'com.apple.ViewBridgeAuxiliary', 'com.apple.touchbarserver.mig', 'com.apple.MenuBarAgent.systemservices',
  'com.apple.dock.fullscreen', 'com.apple.tccd', 'com.apple.tccd.system', 'com.apple.DiskArbitration.diskarbitrationd',
  'com.apple.CoreServices.coreservicesd', 'com.apple.coreservices.quarantine-resolver', 'com.apple.coreservices.launchservicesd',
  'com.apple.audio.audiohald', 'com.apple.audio.coreaudiod', 'com.apple.audio.AudioSession', 'com.apple.audio.AudioComponentRegistrar', 'com.apple.cvmsServ',
];
const DESK_CLIENTS: readonly string[] = ['IOSurfaceRootUserClient', 'AGXDeviceUserClient', 'IOAudioEngineUserClient'];
export const DESK_RULES: readonly string[] = [
  `(allow mach-lookup ${DESK_SERVICES.map((name) => `(global-name ${sbString(name)})`).join(' ')})`,
  `(allow iokit-open-user-client ${DESK_CLIENTS.map((c) => `(iokit-user-client-class ${sbString(c)})`).join(' ')})`,
  '(allow system-info iokit-get-properties user-preference-read)',
  // LibreOffice puts its pipe in /tmp only where `access("/tmp", W_OK)` says yes: that much of the folder, and its pipe.
  '(allow file-write-data (literal "/private/tmp"))',
  '(allow file-write-create file-write-unlink (regex #"^/private/tmp/OSL_PIPE_"))',
  '(allow network-bind network-inbound (local unix-socket (regex #"^/private/tmp/OSL_PIPE_")))',
];
/** **The desk jail** (the chat's judged shell line, `tools/shell-judge.ts`): the window and app services a program with a
 *  window or sound needs (`DESK_RULES`), on top of what the jail already reaches. Seatbelt only. */
export type DeskOf = { readonly desk?: true };
