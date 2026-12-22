// **What a Codex chat thread is given**: the front's own tools, served to it over MCP (`mcp-http.ts`), and the sandbox
// its process starts in where it runs whole in one (`codex-jail.ts`).
import { jailingFor, UNJAILING, type Jailing } from './codex-jail.js';
import { serveTools, type McpHttp } from './mcp-http.js';
import { OWN_RUNS, OWN_SHELLS, type Dispatch, type ManagedTool, type OwnDoor } from './types.js';

/** What of the thread's options this reads (`codex-thread.ts CodexOptions`). */
type Given = { readonly tools?: readonly ManagedTool[]; readonly dispatch?: Dispatch; readonly sealed?: boolean; readonly own?: OwnDoor; readonly native?: object };

/** The front's own tools, where this thread hosts them, and the server they are served on. */
export type Hosting = { readonly tools: readonly ManagedTool[]; readonly dispatch: Dispatch; served: Promise<McpHttp> | null };
export const hostingFor = (opts: Given, tools: readonly ManagedTool[]): Hosting | null =>
  opts.sealed !== true && opts.dispatch !== undefined && tools.length > 0 ? { tools, dispatch: opts.dispatch, served: null } : null;
/** The server the tools are served on, started once. */
export const servedOf = async (hosting: Hosting | null): Promise<McpHttp | null> => (hosting === null ? null : await (hosting.served ??= serveTools(hosting.tools, hosting.dispatch)));

/** Whether the thread's process runs whole in Briefy's sandbox where the machine has one: its own harness on a token the
 *  daemon's forwarder holds. Your own login stays with a process that runs as you. */
const jailable = (opts: Given): boolean => opts.own?.sandbox !== undefined && opts.native === undefined && opts.sealed !== true;
/** Briefy's tools a thread is given: none its own harness does itself (`OWN_RUNS`), but git where its commands run in
 *  the sandbox, for the push and the private fetch the sandbox refuses (`OWN_SHELLS`). */
export const toolsOf = (opts: Given): readonly ManagedTool[] => (opts.tools ?? []).filter((t) => opts.own === undefined || opts.sealed === true || !(jailable(opts) ? OWN_SHELLS : OWN_RUNS).has(t.name));

/** The thread's sandbox, where its process runs in one. */
export const jailingOf = (opts: Given, hosting: Hosting | null): Jailing =>
  opts.own === undefined || !jailable(opts) ? UNJAILING : jailingFor(opts.own, () => servedOf(hosting));
