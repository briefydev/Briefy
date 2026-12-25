// How the holder starts a session the daemon asks for with no sandbox: the environment it runs in, the way out of what
// Briefy sends on for it, and what its row is told of either.
import { EGRESS_RULES, type Egress, type EgressPolicy, type ProxyRules } from './egress.js';
import type { Result } from '../core/result.js';
import type { AsYou, OwnCall } from '../providers/types.js';
import type { RoomDoor } from './adapter.js';
import type { CommandShell } from './open-launch.js';
import { workerEnv } from './env.js';
import type { LeftAsking } from './keeper-left.js';
import type { KeeperOpen } from './keeper-wire.js';
import { javaTold } from './java-trust.js';
import { forwardsFor } from './login-mask.js';
import { authoritiesOf, besideProxy, onwardOf, sendOnward } from './onward.js';
import type { lastAsked, RoomPush } from './session-calls.js';
import type { TerminalEnvironment } from './terminal-env.js';
import { CONFIG_HOOKS_FROM, pastSandbox, type Way } from './worker-git.js';

/** The row of a session that keeps its sandbox though it was asked for without one: restarting it could lose its context. */
export const STAYS_SANDBOXED = 'runs in the sandbox until it is opened again';
export const NO_ENVIRONMENT = 'your terminal’s environment was not available, so it started with the one Briefy gives a session';
/** Said where a session that ran open ended before it was taken up. */
export const BOXED = 'runs in the sandbox: it was started again, and a new session of this task is sandboxed';
/** Said where the daemon could not take in what a checkout's own store holds, so its git goes on writing there. */
export const NOT_TAKEN_IN = 'some of this checkout’s commits could not be copied to your repository, so commits made here are read there only while Briefy runs; the next start tries again';
/** Its proxy asks nothing, as for any program of the user's. */
export const NO_SANDBOX = 'no sandbox: its work was typed at this machine, and the sites it reaches are not asked about';
/** Said where its pushes are asked about from Briefy's hooks folder. */
export const FROM_FOLDER = `on this git, a command here that installs git hooks may fail: run it yourself, in your own terminal. Hooks already installed run as usual, and git ${CONFIG_HOOKS_FROM} or later has no such limit`;
const PROXY = 'the proxy your environment names is not used, since Briefy can use only HTTP and SOCKS5 proxies';
/** Its variables name Briefy's own proxy, which cannot send its traffic on through the user's. */
export const PASSES_PROXY = `${PROXY}: this session’s web traffic goes out without it`;
export const LOGIN_PASSES_PROXY = `${PROXY}: the login calls Briefy forwards for this session go out without it`;

export type Environments = {
  /** The environment a session is asked for in: the one sent, else the one held. One asked for sandboxed drops it. */
  readonly asked: (s: KeeperOpen) => TerminalEnvironment | undefined;
  readonly keep: (workerId: string, environment: TerminalEnvironment | undefined) => void;
  readonly drop: (workerId: string) => void;
  readonly clear: () => void;
};
/** The environments of open sessions, in this process's memory alone: a daemon that started again may hold none. */
export const environmentsHeld = (): Environments => {
  const held = new Map<string, TerminalEnvironment>();
  return {
    asked: (s) => {
      if (s.open === null) held.delete(s.workerId);
      return s.open === null ? undefined : (s.open.environment ?? held.get(s.workerId));
    },
    keep: (workerId, environment) => { if (environment !== undefined) held.set(workerId, environment); },
    drop: (workerId) => { held.delete(workerId); },
    clear: () => { held.clear(); },
  };
};

/** What the holder does itself for its open sessions (`tools/session-held.ts`). */
export type SessionsHeld = {
  /** How the git a command of the session's would start asks at a push, or why it asks at none. `shell`: the one its CLI
   *  hands commands to, or any it may where that is not known. */
  readonly way: (variables: Readonly<Record<string, string>>, o: { readonly cwd: string; readonly shell: CommandShell | undefined }) => Promise<Result<Way, string>>;
  /** Has git ask at each push of a program started in these variables, in the way it was found to. `under`: `SessionReads.asksUnder`. */
  readonly pushes: (ask: RoomPush, variables: Readonly<Record<string, string>>, o: { readonly under: string | undefined; readonly cwd: string; readonly way: Way }) => ReturnType<AsYou['start']>;
  /** Why Briefy asks about a call in `cwd`, read without the daemon. `held`: nothing but its answer lets the call go. */
  readonly weigh: (cwd: string) => (call: OwnCall) => Promise<{ readonly why: string; readonly held: boolean } | null>;
  /** Whether `weigh` reads all of these to the end: each command whole, with the list of the secrets Briefy knows at hand. */
  readonly whole: (calls: readonly OwnCall[]) => boolean;
};

type Through = { readonly through: boolean };
export type Start = {
  readonly open: boolean;
  readonly rules: ProxyRules;
  /** What its proxy asks before it lets a host through: nothing, for an open session. */
  readonly policy: (asked: EgressPolicy) => EgressPolicy;
  /** What its processes are told of a proxy. `through`: its key is put back on the way, so all of it goes by the holder's;
   *  another open session keeps the user's own. */
  readonly told: (egress: Egress, o: Through) => Readonly<Record<string, string>>;
  /** What git asks at its pushes with, and its CLI says who answered a prompt with. */
  readonly pushes: Readonly<Record<string, string>> | undefined;
  /** The folder git writes that question in. */
  readonly asksIn?: string | undefined;
  /** What its row says for as long as it runs, to each daemon that attaches. */
  readonly stands: readonly string[];
  /** What its row says as it starts, as far as it is known when this is asked. */
  readonly notes: (o: Through) => readonly string[];
  /** Its git goes on asking for what it left running (`keeper-left.ts`). */
  readonly end: () => void;
};
const unproxied = (workerId: string, { through }: Through): readonly string[] => (through ? [PASSES_PROXY] : forwardsFor(workerId) ? [LOGIN_PASSES_PROXY] : []);
/** The proxy an open session is told, with the options the user's environment gives every JVM. */
const besideJava = (told: Readonly<Record<string, string>>, user: Readonly<Record<string, string>>): Readonly<Record<string, string>> => ({ ...told, ...javaTold(user, told['JAVA_TOOL_OPTIONS'] ?? '') });
type Asked = Pick<KeeperOpen, 'open' | 'workerId' | 'cwd'>;
type Given = { readonly environment: TerminalEnvironment | undefined; /** Why one asked for without a sandbox has it. */ readonly boxed?: string | undefined; readonly held: SessionsHeld; readonly push: RoomPush; readonly left: Pick<LeftAsking, 'keep'>; readonly reads: RoomDoor['reads']; readonly last: ReturnType<typeof lastAsked> };
const sandboxed = (s: Asked, said: readonly string[] = []): Start => ({ open: false, rules: EGRESS_RULES, policy: (asked) => asked, told: (egress) => egress.env(s.workerId), pushes: undefined, stands: [], notes: () => said, end: () => undefined });
/** How its git asks at a push, or why it runs in the sandbox. */
const wayFor = async (s: Asked, { held, reads }: Pick<Given, 'held' | 'reads'>, variables: Readonly<Record<string, string>>): Promise<Result<Way, string>> =>
  pastSandbox(await held.way(variables, { cwd: s.cwd, shell: reads?.shell }), s.open?.own?.hooksClosed ?? undefined);
const openStart = async (s: Asked, { environment, held, push, left, reads, last }: Given): Promise<Start> => {
  const variables = (): Readonly<Record<string, string>> => environment?.variables() ?? workerEnv(), asks = await wayFor(s, { held, reads }, variables());
  if (!asks.ok) return sandboxed(s, [`runs in the sandbox: ${asks.error}`]);
  const authorities = await authoritiesOf(variables(), s.cwd), asking = await held.pushes(push, variables(), { under: reads?.asksUnder, cwd: s.cwd, way: asks.value }), over = new AbortController(), way = onwardOf(variables(), authorities, over.signal), stop = sendOnward(s.workerId, way);
  const heard = await reads?.record?.answers(variables()), answers = heard === undefined || 'unheard' in heard ? undefined : heard;
  if (answers !== undefined) last.hears(answers);
  return {
    open: true, pushes: { ...asking.env, ...answers?.env }, asksIn: asking.asksIn, rules: { ...EGRESS_RULES, tunnels: 0, open: { way } }, policy: () => () => Promise.resolve(true),
    told: (egress, { through }) => (through ? besideJava(egress.env(s.workerId), variables()) : besideProxy(variables())),
    stands: [NO_SANDBOX],
    notes: ({ through }) => [...(asks.value === 'folder' ? [FROM_FOLDER] : []), ...(heard !== undefined && 'unheard' in heard ? [heard.unheard] : []), ...(environment === undefined ? [NO_ENVIRONMENT] : []), ...(way.unused ? unproxied(s.workerId, { through }) : [])],
    end: () => { over.abort(); stop(); answers?.close(); left.keep(s.workerId, asking.done); },
  };
};
/** One asked for open whose git would not ask at a push stays in the sandbox, and its row says why. */
export const startOf = async (s: Asked, given: Given): Promise<Start> => (s.open === null ? sandboxed(s, given.boxed === undefined ? [] : [given.boxed]) : openStart(s, given));
