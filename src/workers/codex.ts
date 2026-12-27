// Codex as a worker through the Codex SDK: a thread per worktree, sandboxed writes, structured report via
// outputSchema. Codex exec has no per-action approvals, so the one card is the sandbox itself, asked at spawn; every
// call is still put to the never-rules before it runs, through the CLI's own hook (`codex-hooks.ts holdCodexCalls`).
import { contextForCodex } from './context-servers.js';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { CODEX_SHELL_CONFIG, spawnEnv } from './env.js';
import { answerAsk, FACTS_DIR, factsEnv, watchAsks } from './browser-asks.js';
import type { SpawnOptions } from './adapter.js';
import { codexCommands, type CodexCommands } from './codex-commands.js';
import { hooksFileIn, holdCodexCalls, type HeldCalls } from './codex-hooks.js';
import { carryInstructions, untrustedLine } from './codex-checkout.js';
import { codexSetup, codexShares, handSkills } from './codex-skills.js';
import { saidFirst } from './setup-said.js';
import { unsetHere } from './codex-unset.js';
import { heldFile, writeMade } from './room-home.js';
import { attempt, ok, type Result } from '../core/result.js';
import { answerOf } from './filter.js';
import { discovered, mergeModels, newestOf } from '../providers/catalog.js';
import { codexBinary, type VersionRange } from '../providers/cli-bins.js';
import { denialOf, TESTED_ON, type Capability, type PermissionRequest, type Worker, type WorkerAdapter, type WorkerEvent } from './adapter.js';
import { CODEX_NAMES, codexBilling, codexOnToken } from './openai-plan.js';
import { pricedOnKey } from './codex-usage.js';
import { real } from './jail-paths.js';
import { jailScript } from './jail-prefix.js';
import { calling } from './codex-events.js';
import { codexUnasked, openSession, type OpenSession } from './codex-open.js';
import { openCalls, type OpenCalls } from './codex-open-calls.js';
import { layRules } from './codex-rules.js';
import { execSession, reasoningOf, type CodexSession, type RunsOn } from './codex-exec.js';
import { codexHelpers, helperExplained } from './codex-program.js';
import { codexRoom } from './codex-room.js';
import { describeSession } from './describe.js';
import { CODEX_MODELS } from './roles.js';
import { takenUp } from './session-carry.js';
import { readRoomCatalog, roomCatalogFile } from './codex-room-catalog.js';
import { codexSandbox } from './codex-switches.js';
import { codexTurn } from './codex-turn.js';

/** The developer's code-context servers (`/context`) in the CLI's own table; none leaves the table out. */
const contextConfig = ({ context = [], asYou }: SpawnOptions): { readonly mcp_servers?: ReturnType<typeof contextForCodex> } => (context.length === 0 ? {} : { mcp_servers: contextForCodex(context, asYou === undefined ? 'approve' : 'auto') });
/** **A worker fetches no plugin** (task row 83): Codex downloads its plugin catalog and bundles into the home it starts
 *  in when your config turns plugins on — ~62 MB, 621 of 622 files the same in every home — and each worker has a home
 *  of its own, so each paid it again: ~1.0 GB of the 1.2 GB under Briefy's vendor homes on 2026-10-07. Off, as the
 *  front has them (`providers/codex-thread.ts`): in one home on 0.160.0, 0 plugin requests at start, against 7 with
 *  them on (`features.plugins` gates every one, `core-plugins manager.rs`). A room is your CLI as you run it, and keeps
 *  yours. */
const NO_PLUGINS = { features: { plugins: false, apps: false } } as const;
/** **Where nobody can be asked, an installed codex inside this route's tested range** (2026-11-17). Attended work runs
 *  today's pick, the newer, and its start line warns (#240); unattended work on that pick was held before its first
 *  turn, every task, while the exec SDK's own 0.160.0 lay beside the developer's 0.166.0. The range is never widened
 *  here; with none inside, the pick stands and the hold says so (`route-versions.ts`). */
const unattendedPick = (o?: { readonly unattended?: boolean }): { readonly within?: VersionRange } => (o?.unattended === true && TESTED_ON.codex !== undefined ? { within: TESTED_ON.codex } : {});

const CAPABILITY: Capability = {
  id: 'codex',
  // `interrupt` aborts the turn's own signal; exec has no per-action approval, so the one card is the session's, at
  // spawn (`codexApproval`); usage arrives with the completed turn. Nothing steers it and nothing caps a turn.
  // The binary itself starts inside the jail (`jailedCodexPath`), so every process it starts does, on the proxy.
  controls: { stop: 'turn', steer: 'none', permissions: 'at-spawn', usage: 'after-turn', spendCap: 'advisory', confinement: 'jail', egress: 'proxied' },
  window: 200_000,
  toolReliability: 'medium',
  structuredOutput: true,
  cacheSemantics: 'automatic',
  rulesFile: 'AGENTS.md',
  quota: 'plan', // The plan's, or a login of its own; the worker on Briefy's token says what pays now (`paidNow`).
  bootMs: 9000,
  network: 'self',
  screen: 'stream',
  attach: false,
  models: CODEX_MODELS,
  bin: (o) => {
    const bin = codexBinary(unattendedPick(o));
    return bin.ok ? bin.value : null;
  },
};

/** The family's models: the dated slots, each the vendor's newest of its line (task row 63), the login's own default
 *  when it names one they do not, then what the login's catalog offers beyond both — read when asked, because the
 *  catalog lands behind the boot. */
export const codexCapability = (defaultModel: string | null, own: Pick<Capability, 'mayOpen' | 'cliDecides'> = {}, pays: () => Capability['quota'] = () => CAPABILITY.quota): Capability => ({
  ...CAPABILITY, ...own,
  get quota(): Capability['quota'] { return pays(); },
  get models(): readonly string[] {
    const found = discovered('codex-thread');
    return mergeModels([...newestOf(CODEX_MODELS, found), ...(defaultModel === null ? [] : [defaultModel])], found);
  },
});

async function* mapped(events: AsyncIterable<WorkerEvent>, as: (e: WorkerEvent) => Promise<WorkerEvent>): AsyncGenerator<WorkerEvent> {
  for await (const e of events) yield await as(e);
}

/** With no jail its own approval policy and sandbox decide each call, and Briefy asks first (`codex-open.ts`). */
const OPENS = { mayOpen: 'account', cliDecides: true } as const;

/** The SDK takes a path to a binary, not a command line: a one-line script under Briefy's home enters the jail
 *  and execs codex itself — the binary the model lists came from (`cli-bins.ts codexBinary`, task row 63): the SDK's
 *  own, or the developer's on the PATH where it is newer, which an npm install makes a node launcher in front of the
 *  same binary; the one the pool chose for this spawn where it names one (`SpawnOptions.bin`, the lease's own) — and
 *  every process codex starts is a child of the jail. A machine with no codex throws here, as the
 *  launcher's missing module used to, with the line that says so — its call hook let go first.
 *
 *  **The call hook is turned on here**, before the subcommand, for every Codex process this worker starts. `held`: its
 *  trust, and the checkout named untrusted (`codex-checkout.ts`), as settings given after the subcommand, `exec` by the SDK
 *  and `app-server` by Briefy (`codex-app.ts`), where every supported Codex reads them. */
const jailedCodexPath = (o: SpawnOptions, calls: Result<HeldCalls, string>): { readonly file: string; readonly script: string; readonly held: string[] } => {
  const codex = o.bin === undefined || o.bin === '' ? codexBinary() : ok(o.bin);
  if (!codex.ok) {
    if (calls.ok) calls.value.close();
    throw new Error(codex.error);
  }
  const { flags, settings } = calls.ok ? calls.value : { flags: [], settings: [] };
  // Codex keeps a copy of its shell's variables on disk for its commands; the terminal's are kept in memory alone.
  // By where it really is: its installer's link on the PATH leads through your Codex home, which the jail closes.
  return { file: codex.value, script: jailScript(o.workerId, o.jail.wrapWorker(real(codex.value), [...flags, ...(o.terminal === undefined && o.asYou === undefined ? [] : ['--disable', 'shell_snapshot'])]), '"$@"', { session: true }), held: [...settings, untrustedLine(o.cwd)] };
};

/** The same plan-compatible catalog as a room, written before the SDK starts any CLI process. */
const prepareCatalog = async (file: string, home: string | null): Promise<string | null> => {
  if (home === null) return 'Codex needs its private home to prepare its model settings.';
  const read = await readRoomCatalog(file);
  if (!read.ok) return read.error.replace('Reopen the agent tab to retry.', 'Resume the task to retry.');
  const written = attempt(() => { writeMade(roomCatalogFile(home), read.value); });
  return written.ok ? null : written.error.message;
};
const catalogConfig = (home: string | null): { readonly model_catalog_json?: string } => home === null ? {} : { model_catalog_json: roomCatalogFile(home) };

/** **The one card**: the whole session's shell, asked once at spawn — and, under a dial that already grants the
 *  worktree, granted by the dial and never asked at all (T61). The worktree *is* the sandbox: asking leave to
 *  write inside it contradicts both the profile and the jail, and it was asked three times in thirty minutes on
 *  the drive (2026-09-21, #2 #4 #7). Its words are one table — what the session may do, how far it reaches, and
 *  whether git takes it back (`describe.ts describeSession`); a read-only session is not irreversible and does
 *  not claim to edit anything.
 *
 *  **Not reversible** for an editing session: it covers every command the session runs, a push among them, which
 *  is what `describe.ts` says of any one shell call. `what` says "for the whole session", because a reader of
 *  the digest sees only that sentence, and the duration is what makes it a blanket. */
export const codexApproval = (o: Pick<SpawnOptions, 'cwd' | 'mode'>): PermissionRequest => describeSession('Codex', { tool: 'codex', cwd: o.cwd, readOnly: o.mode === 'review' });

/** The card for the whole session; none for an open worker, each call of which its own Codex decides or asks about. */
const sessionRefusal = (o: SpawnOptions): Promise<string | null> => (o.asYou === undefined ? o.onPermission(codexApproval(o)).then(denialOf) : Promise.resolve(null));
/** Its login; an open worker's server takes its own (`codex-app.ts warmServer`). */
const loginFor = (o: SpawnOptions): Pick<ReturnType<typeof codexOnToken>, 'env' | 'config' | 'forget'> => (o.asYou === undefined ? codexOnToken(o.workerId) : { env: {}, config: {}, forget: () => undefined });
const rulesLaid = (o: SpawnOptions, script: string | undefined): Promise<string | null> => (o.asYou === undefined || o.vendorHome === null ? Promise.resolve(null) : layRules(o.vendorHome, script));

const callsOf = (o: SpawnOptions): OpenCalls | undefined => (o.asYou === undefined ? undefined : openCalls(o, o.asYou));
type Started = { readonly codex: string; readonly script: string; readonly held: string[]; readonly env: Record<string, string>; readonly config: Parameters<typeof execSession>[1]['config']; readonly commands: CodexCommands };
type Session = CodexSession & Pick<OpenSession, 'said' | 'close'> & Partial<Pick<OpenSession, 'dial'>>;
const sessionFor = (o: SpawnOptions, calls: OpenCalls | undefined, { codex, script, env, config, held, commands }: Started): Session =>
  o.asYou === undefined || calls === undefined || o.vendorHome === null
    ? { ...execSession(o, { script, env, config, held, asWritten: commands.asWritten }), said: () => Promise.resolve([]), close: () => Promise.resolve() }
    : openSession(o, o.asYou, { codex, script, env, config, held, home: o.vendorHome, first: commands.first, calls });

/** What pays for a Codex on Briefy's token: read when asked, because a plan or a key can come and go while the daemon runs.
 *  `stated`: the answer of a process that does not hold the live one (`briefy doctor`). */
const paidNow = (stated?: Capability['quota']) => (): Capability['quota'] => stated ?? codexBilling() ?? CAPABILITY.quota;

export const codexAdapterFor = (defaultModel: string | null, stated?: Capability['quota']): WorkerAdapter => ({
  capability: codexCapability(defaultModel, OPENS, paidNow(stated)),
  // Your own Codex on its real terminal, in a room of its own (rooms P1b, task row 5).
  room: codexRoom(CAPABILITY),
  // The worker's call hook, in its home as the room's is: read-only to its jail, so no call of its can rewrite the hook.
  held: heldFile(hooksFileIn), unasked: codexUnasked, ownSandbox: (repo) => codexSandbox([join(repo, '.codex')]),
  // Your own Codex skills, read where they live, and the helper program its commands run through.
  setup: codexSetup, shares: async (home) => [...await codexShares(home), ...await codexHelpers([{}, unattendedPick({ unattended: true })])],
  spawn: (given) => {
    const { o, carried } = takenUp(given, { folder: 'sessions', file: (id) => `${id}.jsonl`, nested: true });
    /** The turn running now, cut by `interrupt` (row 50): a thread aborted mid-turn resumes whole, measured on 0.157.1. */
    let turn: ReturnType<typeof codexTurn> | null = null;
    // Every call put to the never-rules before it runs; a worker whose calls cannot be held refuses its turns (below).
    // A call refused is told to the turn it was refused in, which the SDK's stream never says (`codex-hooks.ts Refused`).
    const own = callsOf(o), commands = codexCommands(o), calls = holdCodexCalls({ ...o, first: commands.first, asks: own?.first, refused: (r) => { for (const e of calling({ ...r, gave: { ...answerOf(r.why, { ok: false }), refused: true } })) turn?.tell(e); } });
    // The scrubbed environment (E8), which this adapter had never been given: it inherited the daemon's whole one.
    const { file, script, held } = jailedCodexPath(o, calls), explained = helperExplained(file, o.jail.rules);
    // A thread on a socket hosts no tool of Briefy's, so its goals on the paired Chrome (T5) go by file: `briefy
    // browser do` in a command it runs writes into its facts directory, and the answer comes back beside it.
    const facts = o.vendorHome === null ? null : join(o.vendorHome, FACTS_DIR), asks = facts === null ? null : watchAsks(facts, (ask, signal) => answerAsk(o.browser, ask, signal));
    // On a token Briefy holds (`openai-plan.ts`): the plan you consented to, or your key — a placeholder in the process, the
    // token in the daemon's forwarder alone. No `auth.json` of yours is read or copied.
    const login = loginFor(o), env = { ...spawnEnv(o, CODEX_NAMES), ...(o.vendorHome === null ? {} : { CODEX_HOME: o.vendorHome }), ...(facts === null ? {} : factsEnv(facts)), ...login.env };
    const config = { ...catalogConfig(o.vendorHome), ...contextConfig(o), ...NO_PLUGINS, ...login.config, ...CODEX_SHELL_CONFIG };
    const session = sessionFor(o, own, { codex: file, script, env, config, held, commands });
    let on: RunsOn = { model: o.model, effort: null };
    const reopened = (next: RunsOn): void => { on = next; session.reopen(next); };
    let gate: Promise<string | null> | null = null;
    let catalog: Promise<string | null> | null = null;
    /** What handing it your skills left out, said on its first turn (`setup-said.ts`). */
    let handed: Promise<readonly string[]> = Promise.resolve([]);
    const told = saidFirst(async () => [...await session.said(), ...commands.said(env), ...(o.asYou === undefined ? await unsetHere(o.vendorHome, env) : []), ...await handed]);
    const refusal = (): Promise<string | null> => {
      gate ??= calls.ok ? sessionRefusal(o) : Promise.resolve(calls.error);
      // The checkout's instructions, carried into the home before every turn, the task's rules as they now stand.
      return gate.then(async (refused) => {
        if (refused !== null) return refused;
        // The repo's packs and your own skills as skills of its home (`codex-skills.ts handSkills`), before its first turn.
        catalog ??= prepareCatalog(file, o.vendorHome).then(async (problem) => { if (problem === null) await (handed = handSkills(o.vendorHome, o.packs ?? [], { reads: o.jail.rules.reads })); return problem ?? await rulesLaid(o, commands.script); });
        return await catalog ?? carryInstructions(o.vendorHome, o.cwd, own === undefined ? undefined : []);
      });
    };
    const worker: Worker = {
      id: o.workerId,
      capability: codexCapability(defaultModel, OPENS, paidNow(stated)),
      async *send(input, signal, report) {
        const refused = await refusal();
        if (refused !== null) {
          yield { type: 'error', message: refused };
          return;
        }
        await carried;
        const paid = codexBilling();
        const own = codexTurn((stopped) => mapped(session.turn(input, report, stopped), async (e) => pricedOnKey(await explained(e), [paid, codexBilling()])), signal, session.settled);
        turn = own;
        try {
          yield* told(own.events);
        } finally {
          await own.interrupt();
          if (turn === own) turn = null;
        }
      },
      levelOf: reasoningOf, interrupt: async () => { await turn?.interrupt(); },
      kept: () => { const id = session.id(); return id === null || o.vendorHome === null ? null : { session: id, home: o.vendorHome, cwd: o.cwd }; },
      ...(o.resume === undefined ? {} : { resumed: o.resume }),
      // The effort dial (2026-09-25): the thread is opened again on its own id with the new reasoning level, which
      // this vendor takes per thread; before its first turn it has no id, and is simply started at that level.
      tune: ({ effort }) => {
        reopened({ ...on, effort });
        return Promise.resolve();
      },
      // Row 50: the next turn on another model, the thread kept — measured: a thread resumed on another model and
      // effort answered from every turn before it.
      retarget: (model) => {
        reopened({ ...on, model });
        return Promise.resolve(ok(model));
      },
      ...(session.dial === undefined ? {} : { dial: session.dial }),
      // The launcher script is one per spawn; it goes with the worker (R20 review nit), and so does the ask watch.
      close: async () => {
        try { await turn?.interrupt(); await session.close(); }
        finally {
          asks?.close();
          if (calls.ok) calls.value.close();
          login.forget();
          await Promise.all([script, `${script}.exit`].map((path) => rm(path, { force: true })));
        }
      },
    };
    return worker;
  },
});
