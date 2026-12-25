// How the holder starts a session the daemon asks for with no sandbox: the environment it runs in, the way out of what
// Briefy sends on for it, and what its row is told of either.
import { EGRESS_RULES, type Egress, type EgressPolicy, type ProxyRules } from './egress.js';
import { workerEnv } from './env.js';
import type { KeeperOpen } from './keeper-wire.js';
import { javaTold } from './java-trust.js';
import { forwardsFor } from './login-mask.js';
import { authoritiesOf, besideProxy, onwardOf, sendOnward } from './onward.js';
import type { TerminalEnvironment } from './terminal-env.js';

/** The row of a session that keeps its sandbox though it was asked for without one: restarting it could lose its context. */
export const STAYS_SANDBOXED = 'runs in the sandbox until it is opened again';
export const NO_ENVIRONMENT = 'your terminal’s environment was not available, so it started with the one Briefy gives a session';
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

type Through = { readonly through: boolean };
export type Start = {
  readonly open: boolean;
  readonly rules: ProxyRules;
  /** What its proxy asks before it lets a host through: nothing, for an open session. */
  readonly policy: (asked: EgressPolicy) => EgressPolicy;
  /** What its processes are told of a proxy. `through`: its key is put back on the way, so all of it goes by the holder's;
   *  another open session keeps the user's own. */
  readonly told: (egress: Egress, o: Through) => Readonly<Record<string, string>>;
  /** What its row says, as far as it is known when this is asked. */
  readonly notes: (o: Through) => readonly string[];
  readonly end: () => void;
};
const unproxied = (workerId: string, { through }: Through): readonly string[] => (through ? [PASSES_PROXY] : forwardsFor(workerId) ? [LOGIN_PASSES_PROXY] : []);
/** The proxy an open session is told, with the options the user's environment gives every JVM. */
const besideJava = (told: Readonly<Record<string, string>>, user: Readonly<Record<string, string>>): Readonly<Record<string, string>> => ({ ...told, ...javaTold(user, told['JAVA_TOOL_OPTIONS'] ?? '') });
type Asked = Pick<KeeperOpen, 'open' | 'workerId' | 'cwd'>;
const openStart = async (s: Asked, environment: TerminalEnvironment | undefined): Promise<Start> => {
  const variables = (): Readonly<Record<string, string>> => environment?.variables() ?? workerEnv();
  const authorities = await authoritiesOf(variables(), s.cwd), over = new AbortController(), way = onwardOf(variables(), authorities, over.signal), stop = sendOnward(s.workerId, way);
  return {
    open: true, rules: { ...EGRESS_RULES, tunnels: 0, open: { way } }, policy: () => () => Promise.resolve(true),
    told: (egress, { through }) => (through ? besideJava(egress.env(s.workerId), variables()) : besideProxy(variables())),
    notes: ({ through }) => [...(environment === undefined ? [NO_ENVIRONMENT] : []), ...(way.unused ? unproxied(s.workerId, { through }) : [])],
    end: () => { over.abort(); stop(); },
  };
};
export const startOf = async (s: Asked, environment: TerminalEnvironment | undefined): Promise<Start> =>
  s.open === null ? { open: false, rules: EGRESS_RULES, policy: (asked) => asked, told: (egress) => egress.env(s.workerId), notes: () => [], end: () => undefined } : openStart(s, environment);
