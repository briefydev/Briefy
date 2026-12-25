// **The chat's Codex, whole, in Briefy's sandbox** (`tools/sandbox.ts`), as a Codex worker runs (`workers/codex.ts
// jailedCodexPath`): its app-server starts in the jail, so every command, edit and server it runs is the jail's. Its home
// is the chat's own, with your settings and no login in it; the model is reached through the daemon's forwarder, which
// holds the token (`workers/openai-plan.ts`), and Briefy's tools through their bridge on loopback (`mcp-http.ts`), both
// doors of the jail. A push or a publish goes through Briefy's git tool, as the person, on a card.
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { forwarderPorts } from '../workers/egress-link.js';
import { spawnEnv } from '../workers/env.js';
import { chatHomeFor } from '../workers/vendor-home.js';
import { releaseServer, warmServer, type AppServer, type Confined } from './codex-app.js';
import type { McpHttp } from './mcp-http.js';
import { whereCommandsRun, type OwnDoor } from './types.js';

/** The one home every Codex chat keeps its threads in. */
const HOME = 'chat-codex';

/** The process's sandbox, what the thread is told of it, and what ends its say on the proxy; or why there is none, which
 *  the thread is told and under which it runs as the person. */
export type CodexJail = { readonly confined: Confined | null; readonly said: readonly string[]; readonly done: () => void };

const UNJAILED: CodexJail = { confined: null, said: [], done: () => undefined };
const outside = (why: string): CodexJail => ({ ...UNJAILED, said: [whereCommandsRun(err(why), 'Your commands')] });

/** **The program's own file, and the folder it lies with**, as the home's line reads a link on your PATH
 *  (`workers/jail-home.ts ranFrom`): the one above the folder its file is in. Codex's own installer keeps both in
 *  `~/.codex`, which every jail hides whole, behind links the jail cannot follow. */
const programOf = async (bin: string): Promise<Result<{ readonly file: string; readonly folder: string }, string>> => {
  const found = await tryCatch(() => realpath(bin));
  return found.ok ? ok({ file: found.value, folder: dirname(dirname(found.value)) }) : err(`Briefy could not find the codex program at ${bin}: ${found.error.message}`);
};

/** **The sandbox the chat's app-server starts in**: `bin` read there, its bridges among what it reaches. */
export const codexJail = async (own: OwnDoor, bridges: readonly McpHttp[], bin: string): Promise<Result<CodexJail, string>> => {
  if (own.sandbox === undefined) return ok(UNJAILED);
  const [home, program] = await Promise.all([chatHomeFor(HOME, 'codex'), programOf(bin)]);
  if (!home.ok) return home;
  if (!program.ok) return program;
  const box = await own.sandbox({ vendor: [home.value], doors: [...forwarderPorts(), ...bridges.map((b) => b.port)], reads: bridges.map((b) => b.file), programs: [program.value.folder] });
  if (!box.ok) return ok(outside(box.error));
  const { jail, env, done } = box.value;
  // A worker's environment, with the proxy over it: none of the daemon's keys, and its own home.
  const confined: Confined = { key: `chat-${randomUUID()}`, jail, env: { ...spawnEnv({ port: 0, jail, egress: env }), CODEX_HOME: home.value }, program: program.value.file };
  return ok({ confined, said: [whereCommandsRun(box, 'Your commands')], done });
};

/** The binary a thread's process is spawned on, and that process's own config. */
type Launch = { readonly bin: string; readonly server: Readonly<Record<string, unknown>> };
/** The process a thread opens on, and what the thread is told of where its commands run. */
type Started = { readonly server: AppServer; readonly said: readonly string[] };

/** **The process a thread opens on**: the one `given`, else this binary's warm one, in the thread's sandbox where it
 *  has one, stopped with its `owner`. */
const startedIn = async (jail: Result<CodexJail, string>, owner: object, launch: Launch, given: AppServer | undefined): Promise<Result<Started, string>> => {
  if (!jail.ok) return jail;
  const { confined, said } = jail.value;
  const server = given === undefined ? await warmServer(launch.bin, launch.server, confined === null ? {} : { confined, owner }) : ok(given);
  return server.ok ? ok({ server: server.value, said }) : server;
};

/** **A thread's sandbox, made once** for its provider, and whether its process is in it: `bridges` serve Briefy's tools
 *  first, since the jail lets the process reach them. Its say on the proxy ends, and its process stops, with `close`. */
export type Jailing = { readonly start: (launch: Launch, given?: AppServer) => Promise<Result<Started, string>>; readonly inside: () => boolean; readonly close: () => Promise<void> };

/** For a thread whose process runs as it is: its own login with it, or no own shell to hold. */
export const UNJAILING: Jailing = { start: (launch, given) => startedIn(ok(UNJAILED), {}, launch, given), inside: () => false, close: () => Promise.resolve() };

/** `held`: its thread ran in the sandbox before, so it opens in no process outside one. */
export const jailingFor = (own: OwnDoor, o: { readonly bridges: () => Promise<readonly McpHttp[]>; readonly held: boolean }): Jailing => {
  let made: Promise<Result<CodexJail, string>> | null = null;
  let inside = o.held;
  const owner = {};
  const make = async (bin: string): Promise<Result<CodexJail, string>> => {
    const jail = await codexJail(own, await o.bridges(), bin);
    if (o.held && jail.ok && jail.value.confined === null) { made = null; return err(`Briefy’s sandbox did not start again for this chat. ${jail.value.said.join(' ')}`); }
    if (!jail.ok) made = null;
    else inside = jail.value.confined !== null;
    return jail;
  };
  return {
    start: async (launch, given) => startedIn(await (made ??= make(launch.bin)), owner, launch, given),
    inside: () => inside,
    close: async () => {
      const jail = made === null ? null : await made;
      releaseServer(owner);
      if (jail?.ok === true) jail.value.done();
    },
  };
};
