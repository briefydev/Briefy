import { sbString } from './jail-net.js';

/** **The macOS services a jailed process may look up, and no other** (rooms task row 6, the reference's sandbox
 *  parity-plus). Every one was reachable but the clipboard's; every vendor sandbox keeps a short list. This is Anthropic's
 *  sandbox-runtime base list (after Chrome's policy) — logs, notifications, fonts, user and group lookups, the temp-dir
 *  helper, power, the app database read-only — with TLS trust evaluation beside it, since the jail's one way out is
 *  https. Left out on purpose: the clipboard (read, whatever was copied last, a password among it; written, a command
 *  in front of the next paste), the keychain's server, Apple Events, and launching apps, which would run outside the
 *  jail. */
const SERVICES: readonly string[] = [
  'com.apple.audio.systemsoundserver',
  'com.apple.distributed_notifications@Uv3',
  'com.apple.FontObjectsServer',
  'com.apple.fonts',
  'com.apple.logd',
  'com.apple.lsd.mapdb',
  'com.apple.PowerManagement.control',
  'com.apple.system.logger',
  'com.apple.system.notification_center',
  'com.apple.system.opendirectoryd.libinfo',
  'com.apple.system.opendirectoryd.membership',
  'com.apple.bsd.dirhelper',
  'com.apple.securityd.xpc',
  'com.apple.trustd.agent',
  // File watching: `fs.watch`, a dev server's reload, a CLI that watches its own files (2026-09-30: without it the
  // third CLI quit at its first screen). The service answers only for paths the watcher may read.
  'com.apple.FSEvents',
];

/** **The one service a jailed process may offer, and look up**: a headless Chromium's own, named for the browser's process.
 *  The browser hands each process it starts its ports there: it ends at once where it cannot offer it, and those
 *  processes end where they cannot look it up. Chromium's name alone: Chrome and other browsers go by their own. */
const CHROMIUM_PORTS = '^org\\.chromium\\.Chromium\\.MachPortRendezvousServer\\.[0-9]+$';
/** The one kernel driver a jailed process may open: the power one, where a headless Chromium asks to hear of sleep as it
 *  starts, and crashes where it cannot. The graphics drivers stay shut: it draws without them. */
const POWER_DRIVER = 'RootDomainUserClient';

/** The seatbelt lines that open them. */
export const serviceRules = (): readonly string[] => [
  `(allow mach-lookup ${SERVICES.map((name) => `(global-name ${sbString(name)})`).join(' ')})`,
  `(allow mach-register mach-lookup (global-name-regex ${sbString(CHROMIUM_PORTS)}))`,
  `(allow iokit-open-user-client (iokit-user-client-class ${sbString(POWER_DRIVER)}))`,
];
