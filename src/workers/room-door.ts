// A room-only CLI's door, made from what differs by CLI (rooms P3, task row 19): its name and the other names it is
// installed under, the versions a room opens on, its home readied and what it is told to find it by, its command line,
// its titles, what a never-rule is answered with and in whose words, and the login its rooms can be given. Everything
// else a room is — its terminal, its hooks' channel, its stillness — is `roomTerminal`'s.
import { packageIn } from '../providers/cli-news.js';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import { onPath } from '../providers/cli-bins.js';
import { specOf } from '../providers/keys.js';
import type { Capability, RoomCli, RoomDoor, RoomSpawn } from './adapter.js';
import type { HookDialect } from './hooks.js';
import { spawnEnv } from './env.js';
import { onwardFor } from './onward.js';
import { sourceOf, type Forwarder, type Masked, type RealToken } from './login-mask.js';
import { ok, type Result } from '../core/result.js';
import type { OwnStart } from './own-start.js';
import { readyCli, type RoomVersions } from './room-cli.js';
import { ROOM_TERMINAL } from './pty-worker.js';
import type { Titles } from './room-signals.js';
import type { Refusal } from './room-refusal.js';
import { roomHome, writeMade } from './room-home.js';
import { roomTerminal, type RoomTerminal } from './room-terminal.js';
import type { TerminalEnvironment } from './terminal-env.js';

/** The room's home, the folder its hooks write into, its worktree, the login you gave its rooms (or null), and — on a
 *  door that masks it — the placeholder and address the room is given in its place (or null). */
export type Readied = { readonly home: string; readonly facts: string; readonly cwd: string; readonly token: string | null; readonly masked: Masked | null; /** The CLI's. */ readonly version?: string; /** The variables of the terminal it was opened from, where it starts in them. */ readonly environment?: TerminalEnvironment | undefined; /** As `RoomSpawn.own`. */ readonly own?: OwnStart | undefined };

/** A key the room never holds (keyless rooms, task row 26): the door's forwarder, and how the real token is had from the
 *  key you gave its agents — as it is, or traded for a short-lived one — at each call. Never a CLI's own sign-in, read
 *  where the daemon runs (task row 106: Cursor's was, from the Keychain). */
type MaskedLogin = { readonly masks: Forwarder; readonly real: (sealed: string) => RealToken; /** Whether this version of the CLI runs on a key. Absent: each does. */ readonly readsKey?: (version: string) => boolean };

/** The card for an Anthropic API key a CLI's rooms run on, carried in the variable its CLIs read (Pi, Crush). */
export const ANTHROPIC_KEY_LOGIN: NonNullable<RoomDoor['login']> = { env: specOf('anthropic').env, asks: 'an Anthropic API key', make: specOf('anthropic').make, shape: specOf('anthropic').shape };

/** A login carried as you gave it — a key the vendor takes as it is, never traded — behind this forwarder. */
export const asGiven = (masks: Forwarder): MaskedLogin => ({ masks, real: (key) => () => Promise.resolve(key) });

/** The real token a room's calls are carried on: the key you gave its agents, else none. */
const realOf = (m: MaskedLogin, r: Pick<RoomSpawn, 'cli' | 'token'>): RealToken | null => (r.token === null || m.readsKey?.(r.cli.version) === false ? null : m.real(r.token));

/** A CLI that owns authentication holds the key itself; its terminal and news must never reveal it. */
const secretsOf = (masked: Masked | null, token: string | null): readonly string[] => masked === null && token !== null ? [token] : [];

/** The login a room met at a TLS door is told (`login-mask-tls.ts`): the placeholder in its CLI's variable, and its
 *  authority's certificate to trust — written in its home, read by Node and Bun alike (`NODE_EXTRA_CA_CERTS`, added
 *  to the roots they trust, so every other host is checked as before). Nothing where the room holds no mask. */
export const doorLogin = (o: Pick<Readied, 'home' | 'masked'>, env: string): Readonly<Record<string, string>> => {
  const ca = caFile(o);
  return ca === null || o.masked === null ? {} : { [env]: o.masked.placeholder, NODE_EXTRA_CA_CERTS: ca };
};

/** The same for a CLI that reads the authorities it trusts from `SSL_CERT_FILE` (Go, Python, rustls builds — proven on
 *  Crush and Grok with `scripts/cli-trace.mts --trust SSL_CERT_FILE`), some in place of the roots they
 *  would trust — Crush's Go did (2026-10-03: one unknown root in the file failed Anthropic's TLS, x509 unknown
 *  authority; this bundle reached it, a 401 for a fake key): a bundle of the roots Node
 *  trusts with the room's authority after them, so every other host is still checked against the public roots. */
export const bundleLogin = (o: Pick<Readied, 'home' | 'masked'>, env: string): Readonly<Record<string, string>> => {
  if (o.masked?.ca === undefined) return {};
  const bundle = join(o.home, 'briefy-room-ca-bundle.pem');
  writeMade(bundle, [...rootCertificates, o.masked.ca].join('\n'));
  return { [env]: o.masked.placeholder, SSL_CERT_FILE: bundle };
};

/** The room's authority's certificate, written in its home for its CLI to trust: where it is, or null where the room
 *  is met at no TLS door. */
const caFile = (o: Pick<Readied, 'home' | 'masked'>): string | null => {
  if (o.masked?.ca === undefined) return null;
  const ca = join(o.home, 'briefy-room-ca.pem');
  writeMade(ca, o.masked.ca);
  return ca;
};

/** An open session's certificate file replaces the one its environment names, so it holds the user's authorities too. */
const besideYours = (masked: Masked | null, workerId: string): Masked | null => (masked?.ca === undefined ? masked : { ...masked, ca: [...(onwardFor(workerId)?.authorities ?? []), masked.ca].join('\n') });

/** What a room's command line is made from: its session, whether it is taken up again, and a first prompt (`/again`). */
export type Opening = Pick<RoomSpawn, 'session' | 'resume' | 'first'>;

/** Whether a key given to Briefy pays for the session a home is made ready for. */
export const givenKey = (opening: Pick<RoomSpawn, 'token'> | undefined): boolean => (opening?.token ?? null) !== null;

/** A session the room names up front, or the same one taken up again. */
export const sessionArgs = (r: Opening): readonly string[] => (r.resume ? ['--resume', r.session] : ['--session-id', r.session]);

/** A session the CLI named itself, taken up again by `flag` once the room has learnt it; null for a new one. */
export const resumedBy = (flag: string, r: Opening): readonly string[] | null => (r.resume && r.session !== '' ? [flag, r.session] : null);

/** A first prompt behind the CLI's own flag: `/again`'s on a new session, or the words `/tell` gave on the session
 *  taken up again — a session taken up again has no other first prompt. Each takes them after the session's own
 *  history (proven 2026-10-01: Gemini 0.62.0 against a stand-in API, four runs of four; Copilot 1.0.89 live). */
export const firstArg = (flag: string, r: Opening): readonly string[] => (r.first === undefined ? [] : [flag, r.first]);

/** How its hooks speak and its calls are read; a CLI started as the user starts it has no hook of Briefy's to read. */
type Hears =
  | { readonly asStarted?: undefined; readonly dialect?: HookDialect; readonly reads?: RoomDoor['reads'] }
  | { readonly asStarted: true; readonly dialect?: undefined; readonly reads?: undefined };

export type DoorSpec = {
  readonly cli: string;
  /** Other names the CLI is installed under, tried after its own. */
  readonly also?: readonly string[];
  /** Finds it where a program of its name may be another: its file, or why there is none. */
  readonly find?: () => Promise<Result<string | null, string>>;
  readonly versions: RoomVersions;
  /** The command that updates it, for the refusal of one too old. */
  readonly update: string;
  /** The npm package its releases are in, where `update` does not name it. */
  readonly pkg?: string;
  /** The home readied, and what the CLI is told to find it by. */
  readonly home: (r: Readied) => Readonly<Record<string, string>>;
  /** What comes before the CLI starts (`RoomDoor.prepare`), after its login's forwarder is up. */
  readonly prepare?: RoomDoor['prepare'];
  /** Why a session of this copy of the CLI has the sandbox (`RoomCli.boxed`), or null. */
  readonly unheld?: (cli: RoomCli) => Promise<string | null>;
  /** With `unheld`, what its sessions with no sandbox start with (`RoomDoor`). */
  readonly own?: RoomDoor['own'];
  readonly ownLogin?: RoomDoor['ownLogin'];
  readonly ownKeys?: RoomDoor['ownKeys'];
  readonly paysOwn?: RoomDoor['paysOwn'];
  /** What a session with no sandbox says on the row as a prompt comes, before its CLI goes on with it (`RoomTerminal.promptSaid`). */
  readonly promptSaid?: (env: NodeJS.ProcessEnv) => NonNullable<RoomTerminal['promptSaid']>;
  /** Takes back what `prepare` put outside the home, once the program has ended. What it could not, as the row says it. */
  readonly ended?: (at: Pick<Readied, 'home' | 'cwd'>) => Promise<readonly string[]>;
  readonly boxes?: RoomDoor['boxes'];
  readonly firstHookMs?: number;
  readonly slowStart?: RoomDoor['slowStart'];
  readonly trust?: RoomDoor['trust'];
  readonly signedOut?: RoomDoor['signedOut'];
  readonly hookOff?: RoomDoor['hookOff'];
  readonly goesOnTrusted?: RoomDoor['goesOnTrusted'];
  readonly hooksAwaitTrust?: RoomDoor['hooksAwaitTrust'];
  readonly heardHere?: RoomDoor['heardHere'];
  readonly args: (r: RoomSpawn, home: string, masked: Masked | null) => readonly string[];
  readonly titles: Titles | null;
  /** `RoomTerminal.unheard` of a session in this home. */
  readonly unheard?: (home: string) => Promise<string | null>;
  readonly floor: 'ask' | 'deny';
  /** How it says it is out of quota, where a room can see it (task row 52). */
  readonly refusal?: Refusal;
  readonly login?: RoomDoor['login'];
  readonly masked?: MaskedLogin;
  readonly toldOnResume?: RoomDoor['toldOnResume'];
  readonly takesFirst?: RoomDoor['takesFirst'];
  readonly ownWord?: RoomDoor['ownWord'];
  /** Briefy's hook files in the home, held from the jail (`RoomDoor.held`, task row 119). */
  readonly held?: RoomDoor['held'];
  /** The checkout's own files the CLI reads as your say, guarded from the jail (`RoomDoor.guarded`, task row 124). */
  readonly guarded?: RoomDoor['guarded'];
} & Hears;

/** Where the CLI is on your PATH, under its own name or another it is installed under — null where it is nowhere. */
const fileOf = (s: DoorSpec): string | null => [s.cli, ...(s.also ?? [])].map((name) => onPath(name)).find((file) => file !== null) ?? null;

/** A row's `RoomDoor.release`: the package it names, else the one its own npm command installs. */
const releaseOf = (r: { readonly file: () => string | null; readonly update: string; readonly pkg?: string | undefined }): NonNullable<RoomDoor['release']> => {
  const pkg = r.pkg ?? packageIn(r.update);
  return { file: r.file, update: r.update, ...(pkg === undefined ? {} : { pkg }) };
};

/** What a door says of its sessions with no sandbox, where it has any. */
const OPEN = ['own', 'ownLogin', 'ownKeys', 'paysOwn', 'asStarted', 'reads', 'boxes', 'firstHookMs', 'slowStart', 'trust', 'signedOut', 'hookOff', 'goesOnTrusted', 'hooksAwaitTrust', 'heardHere'] as const;
const openOf = (spec: DoorSpec): Pick<RoomDoor, typeof OPEN[number]> => Object.fromEntries(OPEN.flatMap((key) => (spec[key] === undefined ? [] : [[key, spec[key]]])));

/** How its hooks speak, and what is said where they do not. */
const hearingOf = ({ dialect, unheard, promptSaid }: DoorSpec, { home, own, environment }: Pick<Readied, 'home' | 'own' | 'environment'>): Pick<RoomTerminal, 'dialect' | 'unheard' | 'promptSaid'> =>
  ({ ...(dialect === undefined ? {} : { dialect }), ...(unheard === undefined ? {} : { unheard: () => unheard(home) }), ...(promptSaid === undefined || own === undefined ? {} : { promptSaid: promptSaid(environment?.variables() ?? process.env) }) });

/** What `ended` does, once: as the program ends, and at the latest as the session closes. */
const endingOf = ({ ended }: DoorSpec, at: Pick<Readied, 'home' | 'cwd'>, told: RoomSpawn['told']): (() => Promise<void>) => {
  let over: Promise<void> | undefined;
  return () => (over ??= (async () => { const left = await ended?.(at) ?? []; if (left.length > 0) await told({ kind: 'setup', said: left.join(' · ') }); })());
};

const foundCli = async (s: DoorSpec): Promise<Result<RoomCli, string>> => {
  const at = await s.find?.() ?? ok(fileOf(s));
  return at.ok ? readyCli({ cli: s.cli, file: at.value, versions: s.versions, update: s.update }) : at;
};
/** The check of the CLI before it opens, and whether the version last read there runs on a key. */
const checkOf = (s: DoorSpec): Pick<RoomDoor, 'ready' | 'readsKey'> => {
  const readsKey = s.masked?.readsKey;
  let version: string | null = null;
  return {
    ready: async () => {
      await s.masked?.masks.ready();
      const found = await foundCli(s), boxed = found.ok ? await s.unheld?.(found.value) ?? null : null;
      if (found.ok) version = found.value.version;
      return found.ok && boxed !== null ? ok({ ...found.value, boxed }) : found;
    },
    ...(readsKey === undefined ? {} : { readsKey: () => version === null || readsKey(version) }),
  };
};

export const roomDoor =
  (s: DoorSpec) =>
  (capability: Capability): RoomDoor => ({
    resident: true,
    noTaskPort: true,
    ...(s.masked === undefined ? {} : { masks: true as const }),
    prepare: async (room) => { await s.masked?.masks.ready(); return (await s.prepare?.(room)) ?? []; },
    ...checkOf(s),
    onPath: () => fileOf(s) !== null,
    release: releaseOf({ file: () => fileOf(s), update: s.update, pkg: s.pkg }),
    open: (o, r) => {
      const { home, facts } = roomHome(o);
      // Most doors hand the room a placeholder; a CLI that owns its authentication takes its key through `home`.
      const real = s.masked === undefined ? null : realOf(s.masked, r);
      const masked = s.masked === undefined || real === null ? null : besideYours(s.masked.masks.mask(real, { who: o.workerId, source: sourceOf(r.token) }), o.workerId);
      const own = s.home({ home, facts, cwd: o.cwd, token: r.token, masked, own: r.own, environment: o.environment, version: r.cli.version }), env = (): Record<string, string> => ({ ...spawnEnv(o), ...ROOM_TERMINAL, ...own });
      // A masked CLI can also report quota refusals from its vendor's answers.
      const refusal = s.refusal ?? (masked?.heard === undefined ? undefined : { where: 'login' as const, heard: masked.heard });
      const end = endingOf(s, { home, cwd: o.cwd }, r.told), told: RoomSpawn['told'] = (news) => { if (news.kind === 'exit') void end(); return r.told(news); };
      const room = roomTerminal({ ...o, capability, told, file: r.cli.file, args: s.args(r, home, masked), env, secrets: secretsOf(masked, r.token), factsDir: facts, titles: s.titles, floor: s.floor, ...hearingOf(s, { home, own: r.own, environment: o.environment }), ...(refusal === undefined ? {} : { refusal }) });
      return masked === null && s.ended === undefined
        ? room
        : {
            ...room,
            close: async () => {
              masked?.forget();
              await room.close();
              await end();
            },
          };
    },
    ...(s.login === undefined ? {} : { login: s.login }),
    ...(s.toldOnResume === undefined ? {} : { toldOnResume: s.toldOnResume }),
    ...(s.takesFirst === undefined ? {} : { takesFirst: s.takesFirst }),
    ...(s.ownWord === undefined ? {} : { ownWord: s.ownWord }),
    ...openOf(s),
    ...(s.held === undefined ? {} : { held: s.held }),
    ...(s.guarded === undefined ? {} : { guarded: s.guarded }),
  });
