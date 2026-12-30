// **What a Codex chat thread is given**: the front's own tools, served to it over MCP (`mcp-http.ts`), and the sandbox
// its process starts in where it runs whole in one (`codex-jail.ts`).
import { jailingFor, UNJAILING, type Jailing } from './codex-jail.js';
import { serveTools, type McpHttp } from './mcp-http.js';
import { OWN_RUNS, OWN_SHELLS, type Dispatch, type ManagedTool, type OwnDoor } from './types.js';

/** What of the thread's options this reads (`codex-thread.ts CodexOptions`). */
type Given = { readonly tools?: readonly ManagedTool[]; readonly dispatch?: Dispatch; readonly sealed?: boolean; readonly holds?: true; readonly own?: OwnDoor | undefined; readonly native?: object };

/** The front's own tools, where this thread hosts them, and the server they are served on. */
export type Hosting = { readonly tools: readonly ManagedTool[]; readonly dispatch: Dispatch; served: Promise<McpHttp> | null };
const hostingFor = (opts: Given, tools: readonly ManagedTool[]): Hosting | null =>
  (opts.sealed !== true || opts.holds === true) && opts.dispatch !== undefined && tools.length > 0 ? { tools, dispatch: opts.dispatch, served: null } : null;
/** The server the tools are served on, started once. */
export const servedOf = async (hosting: Hosting | null): Promise<McpHttp | null> => (hosting === null ? null : await (hosting.served ??= serveTools(hosting.tools, hosting.dispatch)));

/** Whether the thread's process runs whole in Briefy's sandbox where the machine has one: its own harness on a token the
 *  daemon's forwarder holds. Your own login stays with a process that runs as you. */
const jailable = (opts: Given): boolean => opts.own?.sandbox !== undefined && opts.native === undefined && opts.sealed !== true;
/** Briefy's tools a thread is given: none its own harness does itself (`OWN_RUNS`), but git where its commands run in
 *  the sandbox, for the push and the private fetch the sandbox refuses (`OWN_SHELLS`). */
export const toolsOf = (opts: Given): readonly ManagedTool[] => (opts.tools ?? []).filter((t) => opts.own === undefined || opts.sealed === true || !(jailable(opts) ? OWN_SHELLS : OWN_RUNS).has(t.name));

/** The thread's sandbox, where its process runs in one; it reaches the servers of all its `hostings`. */
const jailingOf = (opts: Given, hostings: readonly (Hosting | null)[], o: { readonly held: boolean }): Jailing =>
  opts.own === undefined || !jailable(opts) ? UNJAILING : jailingFor(opts.own, { ...o, bridges: async () => (await Promise.all(hostings.map(servedOf))).filter((served) => served !== null) });

/** **What a chat's thread is hosted with**: its tools and its sandbox, and for a turn on Briefy's tools alone (`bare`)
 *  every tool of the chat, on a server of its own. `widened` starts the sandbox again so that it reaches that one too. */
export type ChatHost = { readonly hosting: Hosting | null; readonly bare: () => Hosting | null; readonly jailing: () => Jailing; readonly inside: () => boolean; readonly widened: () => Promise<void>; readonly close: () => Promise<void> };
export const chatHost = (opts: Given, tools: readonly ManagedTool[]): ChatHost => {
  const hosting = hostingFor(opts, tools);
  let jailing = jailingOf(opts, [hosting], { held: false }), bare: Hosting | null = null;
  const bareOnce = (): Hosting | null => (bare ??= hostingFor(opts, opts.tools ?? []));
  return {
    hosting, bare: bareOnce, jailing: () => jailing, inside: () => jailing.inside(),
    widened: async () => {
      if (!jailing.inside()) return;
      await jailing.close();
      jailing = jailingOf(opts, [hosting, bareOnce()], { held: true });
    },
    close: async () => {
      for (const at of [hosting, bare]) await (await at?.served)?.close();
      await jailing.close();
    },
  };
};
