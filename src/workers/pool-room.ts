export { nativeOwner, type NativeOwner } from './native-owner.js';
// A room's claim on the pool (rooms P1b, task row 4): the developer's own CLI on its own terminal instead of a worker.
// It is never a spare — a spare is a headless session — and it always runs on the room's own worker id, so its
// private home, and the session in it, are the same after a crash or a restart. Its calls are the developer's own
// agent's: no fan-out budget of Briefy's is spent on them, and a never-rule reaches them only as the CLI's own
// question (`room-terminal.ts`).
import { NATIVE_REFUSED } from '../core/words.js';
import { basename, join } from 'node:path';
import type { Mode } from '../core/intent.js';
import type { AdapterId, Forbid, RepoSay, RoomDoor, RoomSpawn, SpawnOptions, Worker, WorkerAdapter, WorkerRef } from './adapter.js';
import type { Egress } from './egress.js';
import type { Jail, JailSpec, Net, WorkerNetwork } from './jail.js';
import { jailSpecOf, netFor } from './jail.js';
import type { SessionLaunch } from './sandbox-for.js';
import { log } from '../core/log.js';
import { opensNamed } from './named-folders.js';
import { endLeg, endLegConfirmed, type Sweeper } from './owned.js';

/** A leg's mark is minted where it is born, and read where it ends (`closeLeg`). */
export { legMark } from './owned.js';
import { residentWorker } from './keeper-client.js';
import { heldIn } from './held-hooks.js';
import { GUARD_NOTE, writeMade } from './room-home.js';
import { setAsideIn, type SetAside } from './set-aside.js';
import type { Worktree } from './worktree.js';
import type { Compiled } from '../memory/compile.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { WorkerCleanupError } from './cleanup.js';
import { writeTaskBrief } from './rules-files.js';
import { freePort } from './env.js';
import type { Left } from './session-left.js';

/** The door the room opens through, checked by whoever asked (`RoomDoor.ready`), and the session it opens on. */
export type RoomClaim = { readonly door: RoomDoor; readonly spawn: RoomSpawn; /** Asked last before its program starts: false once its start is given up. */ readonly wanted?: () => boolean; /** Asked as its program starts: true where the words it was to start on are given up. */ readonly unsaid?: () => boolean };

/** The last waits before each start: what the task left running with no sandbox is gone, and a room's start is still wanted.
 *  `portFor`: a worker's port, asked for before them; where either is not so, the checkout stays the task's. `clearIf`: whether a
 *  spare that `fits` may be handed over as it is. */
export const lastWaits = (left: Pick<Left, 'before' | 'may'>, kept: Map<string, Worktree>): LastWaits => ({
  portFor: async (taskId, worktree, { port, room } = {}) => {
    const free = port ?? (await freePort()), clear = await left.before(taskId);
    if (clear.ok && room?.wanted?.() !== false) return free;
    kept.set(taskId, worktree);
    throw new Error(clear.ok ? 'its start was given up' : clear.error);
  },
  clearIf: async ({ taskId, fits }) => (await left.before(taskId)).ok && !left.may(taskId) && fits(),
});
type LastWaits = {
  readonly portFor: (taskId: string, worktree: Worktree, o?: { readonly port?: number | undefined; readonly room?: RoomClaim | undefined }) => Promise<number>;
  readonly clearIf: (o: { readonly taskId: string; readonly fits: () => boolean }) => Promise<boolean>;
};

/** A room's worker id, which names its private home too (`vendor-home.ts`): the same after a crash or a restart. */
export const roomWorkerId = (taskId: string): string => `room-${taskId}`;

/** Only the prepared launcher directory crosses a respawn, never the previous jail's other settings. */
export const shellsOf = ({ shells }: Pick<Jail, 'shells'>): Pick<Jail, 'shells'> => shells === undefined ? {} : { shells };

/** Park revokes the live task binding before shutdown; its existing lease still owns final executor evidence. */
export const executorRef = (ref: WorkerRef, parked: Iterable<{ readonly worker: Pick<Worker, 'id'>; readonly taskId: string | null; readonly mode: Mode }>): WorkerRef => {
  if (ref.taskId !== null) return ref;
  const retiring = [...parked].find((l) => l.worker.id === ref.workerId);
  return retiring === undefined ? ref : { workerId: ref.workerId, taskId: retiring.taskId, mode: retiring.mode };
};

/** The worker id a spawn runs under: a room's own, a parked worker's kept one (P15), or the next of its adapter's. */
export const workerIdOf = (s: { readonly room: RoomClaim | undefined; readonly taskId: string | null; readonly id: string | undefined }, next: () => string): string => (s.room !== undefined && s.taskId !== null ? roomWorkerId(s.taskId) : (s.id ?? next()));

/** A claim a warm spare can serve: neither a session taken up again nor a room — each starts on a session of its own. */
export const spareServes = (a: { readonly resume: string | undefined; readonly room: RoomClaim | undefined }): boolean => a.resume === undefined && a.room === undefined;

/** Whether anyone can be asked about this pool's work: the runner's `nobodyAsked` (`never.ts nobodyAskedFor`). */
type Asked = { readonly nobodyAsked?: ((by?: { readonly open?: boolean | undefined }) => boolean) | undefined; /** The start has no sandbox. */ readonly open?: boolean | undefined };

/** The binary an adapter's workers spawn now (`Capability.bin`), '' for one that spawns no CLI. */
const binOf = (adapter: WorkerAdapter, o: Asked = {}): string => adapter.capability.bin?.({ unattended: o.nobodyAsked?.(o) === true }) ?? '';

/** **The binary a spawn runs, and the one it passed over** (2026-11-17): where nobody can be asked, a route may run
 *  another of its installed binaries than attended work would (`codex.ts`), and the start line says which and why
 *  (`route-versions.ts`). `passedOver` is absent where the two are the same. */
export const binsOf = (adapter: WorkerAdapter, o: Asked): { readonly bin: string; readonly passedOver?: string } => {
  const bin = binOf(adapter, o), attended = binOf(adapter);
  return attended === bin ? { bin } : { bin, passedOver: attended };
};

/** What a rules file says of memory, as one key: a CLI may read the file as it starts. */
export const rulesKey = ({ rules, feedback, card }: Compiled): string => JSON.stringify([rules, feedback, card]);

/** **A spare kept as it is** only where it was spawned as the claim wants it: the same mode, the model where the claim
 *  names one, open or in the sandbox as the claim's work runs, its goal's files folder, today's context servers, rules and setup of yours (`setup-stamp.ts`), the folders you name now (`named-folders.ts`), and the binary the last model refresh picked — a spare warmed at boot ran before
 *  it had (task row 63) — for whether anyone can be asked now. Anything else is respawned on the same checkout, still
 *  most of the boot saved. */
export const spawnedAs = (
  spare: { readonly mode: Mode; readonly model: string | null; readonly context?: string; readonly rules?: string; readonly setup?: string; readonly bin?: string; readonly open?: true; readonly jail: Jail },
  want: Asked & { readonly adapter: WorkerAdapter; readonly mode: Mode; readonly model: string | undefined; readonly context: string; readonly rules: string; readonly setup: string; readonly open: boolean; readonly goalFiles?: string },
): boolean => [spare.mode, spare.open === true, spare.context, spare.rules, spare.setup, spare.bin].join('\n') === [want.mode, want.open, want.context, want.rules, want.setup, binOf(want.adapter, want)].join('\n') && (want.model === undefined || spare.model === want.model) && opensNamed(jailSpecOf(spare.jail)) && spare.jail.goalFiles === want.goalFiles;

/** What a spawn is named beyond its checkout: the model the role chose, and the room it opens. */
export const namedOf = (model: string | undefined, room: RoomClaim | undefined): { readonly model?: string; readonly room?: RoomClaim } => ({ ...(model === undefined ? {} : { model }), ...(room === undefined ? {} : { room }) });

/** What a spawn's calls are held to: a worker's, the fan-out budget over the base; a room's, the base alone. */
export const forbidOf = (room: RoomClaim | undefined, base: Forbid, budgeted: () => Forbid): Forbid => (room === undefined ? budgeted() : base);

/** The task a worker's call is for, read at the call: a spare is leased to its task after it spawns. */
export const taskReaderOf = (tasks: ReadonlyMap<string, { readonly taskId: string }>, workerId: string) => (): string | null => tasks.get(workerId)?.taskId ?? null;
/** The folder of yours a room shares (task row 52): its door's — your own CLI's memory for the repo — which every jail
 *  opens to read alone, bubblewrap's too (task row 53); null for a worker and a door that shares none. */
export const memoryOf = (room: RoomClaim | undefined, checkout: string): string | null => (room?.door.memory === undefined ? null : room.door.memory(checkout, room.spawn.cli));

/** Whether a session's program runs with no sandbox, as its holder said. */
export const refNow = (worker: Worker | null): Pick<WorkerRef, 'open' | 'parks'> => ({ ...(worker?.open?.() === true ? { open: true } : {}), ...(worker?.park === undefined ? {} : { parks: true }) });

/** What a room's program starts with: its first words too, but where they are not to be said any more. */
const spawnNow = ({ spawn: { first, ...bare }, unsaid }: RoomClaim): RoomClaim['spawn'] => ({ ...bare, ...(first === undefined || unsaid?.() === true ? {} : { first }) });

/** The worker a spawn makes: the room's terminal — told the folder of yours its jail opened — or the adapter's own. */
export const bornOn = (adapter: WorkerAdapter, options: SpawnOptions, room: RoomClaim | undefined, { memory, session, open, fullAuto }: { readonly memory: string | null; readonly session: Pick<RoomSpawn, 'open' | 'leaves'>; readonly open?: SessionLaunch | undefined; readonly fullAuto?: () => boolean }): Worker => {
  if (room === undefined) return adapter.spawn(options);
  const { reads } = room.door, asked = session.open === undefined || reads === undefined ? {} : open?.session({ cwd: options.cwd, reads, permit: room.spawn.permit, told: room.spawn.told, leaves: session.leaves, fullAuto });
  const spawn = { ...spawnNow(room), ...session, ...asked, ...(memory === null ? {} : { memory }) };
  const jail = jailSpecOf(options.jail);
  return room.door.resident === true && jail !== null ? residentWorker(adapter, options, { room: spawn, jail, own: room.door.own }) : room.door.open(options, spawn);
};

/** A worker and the mark of the leg it runs (`owned.ts legMark`); none where the leg was not the pool's. `sweeper`: the
 *  machine its end reads (`PoolOptions.sweeper`), this one where absent. */
export type Leg = { readonly worker: Worker; readonly leg?: string; readonly sweeper?: Sweeper | undefined };

/** What a leg's end last could not read, said once until it changes: a jailed run cannot read the table at all. */
let unread = '';
const legLine = (id: string, ended: Awaited<ReturnType<typeof endLeg>>): string | null => {
  const line = ended.ok ? (ended.value.count === 0 ? null : `stopped ${String(ended.value.count)} process(es) worker ${id} started that ran on after its leg${ended.value.forced === 0 ? '' : ` · ${String(ended.value.forced)} ignored the ask and were killed`}`) : unread === ended.error ? null : `could not read the process table to end what worker ${id} started: ${ended.error}`;
  unread = ended.ok ? '' : ended.error;
  return line;
};

/** **A leg ends with what it started** (part 16): its worker closed, then every process still carrying the leg's mark —
 *  in its own group, its parent gone, outside the checkout — even where the close failed. A daemon gone before this
 *  leaves them to the next one's sweep, which reads the leg's owner as gone (`owned.ts sweepStrays`). */
const closing = new WeakMap<Worker, Promise<void>>();
const retired = new WeakSet<Worker>();
const unconfirmed = new WeakMap<Worker, import('./owned.js').Held[]>();
const closeOwned = async (l: Leg): Promise<void> => {
  if (l.leg === undefined || l.worker.closesLeg === true) { await l.worker.close(); return; }
  const previous = unconfirmed.get(l.worker), tracked = previous ?? [];
  // The first failed close releases adapter resources. A retry reconciles its owned processes; it does not
  // replay a permanently rejected SDK promise. Native retirement keeps its separate durable proof.
  const ended = await endLegConfirmed(l.leg, l.sweeper, previous === undefined ? () => l.worker.close() : undefined, tracked);
  const line = legLine(l.worker.id, ended);
  if (line !== null) log(line);
  if (!ended.ok) { unconfirmed.set(l.worker, tracked); throw new WorkerCleanupError(ended.error); }
  unconfirmed.delete(l.worker);
};
/** The session a worker leaves for the one after it on the same CLI, where the rotation keeps it: read before it ends. */
export const keptOf = (l: Pick<Leg, 'worker'> & { readonly adapter: AdapterId }, to: AdapterId, how: { readonly keep?: true } | undefined): Pick<SpawnOptions, 'kept'> => {
  const kept = how?.keep === true && to === l.adapter ? l.worker.kept?.() ?? null : null;
  return kept === null ? {} : { kept };
};
export const closeLeg = (l: Leg): Promise<void> => {
  if (retired.has(l.worker)) return Promise.resolve();
  const pending = closing.get(l.worker);
  if (pending !== undefined) return pending;
  const work = tryCatch(() => closeOwned(l)).then((ended) => {
    closing.delete(l.worker);
    if (!ended.ok) throw new WorkerCleanupError(ended.error.message);
    retired.add(l.worker);
  });
  closing.set(l.worker, work);
  return work;
};

export const endNativeLeg = async (leg: string, workerId: string, close?: () => Promise<void>, sweeper?: Sweeper): Promise<Result<void, string>> => {
  const ended = await endLegConfirmed(leg, sweeper, close);
  const line = legLine(workerId, ended);
  if (line !== null) log(line);
  return ended.ok ? ok(undefined) : ended;
};

/** A worker at a pool's close: let go where the stop keeps the rooms and it can be (`Worker.release`, scale step 3) — the
 *  room holder's terminal runs on into the next daemon — else its leg ended. */
export const rotationModel = (l: { readonly adapter: string; readonly model: string | null }, to: string | null, named: string | null | undefined): string | null => named === undefined ? (to === null || to === l.adapter ? l.model : null) : named;

export const endAtClose = (l: Leg, keep: 'rooms' | 'nothing'): Promise<void> => (keep === 'rooms' && l.worker.release !== undefined ? l.worker.release() : closeLeg(l));

/** A worker's network. Where the pool has a proxy every worker's way out is that one, whoever makes its model calls: its
 *  commands install and fetch alike, and a site nobody allowed is one card. Without one only a CLI that calls its own
 *  vendor goes out directly; a worker whose calls the daemon makes stays closed (`jail.ts netFor`). An open worker goes out
 *  as any program of the user's does. */
export const netOf = (egress: Egress | undefined, network: WorkerNetwork, mode: string, open?: true): Net => open === true ? 'https' : throughEgress(egress, egress === undefined ? netFor(network, mode) : 'https');

/** A worker's https, through the egress proxy where the pool has one (`egress.ts`): the jail then lets it reach only
 *  loopback, where the proxy is. A worker that reaches nothing, or only its own loopback, is left as it was. */
export const throughEgress = (egress: Egress | undefined, net: Net): Net => (egress !== undefined && net === 'https' ? 'proxied' : net);

/** A jail's way out (scale step 2): a proxied worker's own port of the proxy and the doors its jail leaves open; a
 *  worker with no way out of its own, none of Briefy's doors — where the proxy holds jails to them. */
export const proxyOf = (egress: Egress | undefined, net: Net, workerId: string): { readonly proxy?: number; readonly doors?: readonly number[] } => {
  if (egress === undefined) return {};
  if (net !== 'proxied') return { proxy: egress.port(), ...(egress.pins?.() === true ? { doors: [] } : {}) };
  const doors = egress.doors?.(workerId) ?? null;
  return { proxy: egress.portFor?.(workerId) ?? egress.port(), ...(doors === null ? {} : { doors }) };
};

/** What a proxied worker's processes are told: the proxy, with the worker as its user. */
export const egressFor = (egress: Egress | undefined, net: Net, workerId: string): { readonly egress?: Readonly<Record<string, string>> } => (egress === undefined || net !== 'proxied' ? {} : { egress: egress.env(workerId) });

/** A say's paths in a checkout: its files and its folders (`RepoSay`). */
export const sayIn = (say: RepoSay | undefined, checkout: string): readonly string[] => [...(say?.files ?? []), ...(say?.folders ?? [])].map((rel) => join(checkout, rel));
/** What of a say bubblewrap holds by an empty folder while it is not there: its folders, and its files where its CLI reads a
 *  folder in their place as nothing (`RepoSay.folderForFile`). */
export const blanksIn = (say: RepoSay | undefined, checkout: string): readonly string[] => sayIn({ files: say?.folderForFile === true ? say.files : [], ...(say?.folders === undefined ? {} : { folders: say.folders }) }, checkout);

/** The room's word on its CLI's say in the checkout (task row 124): read-only in the room, and what was set back before
 *  this start. Written for the agent, who meets the refusal first; the developer hears it from the agent. */
export const guardNote = (cli: string, say: RepoSay, aside: readonly SetAside[]): string => [
  `**${cli} reads these files of the repo as the developer's own say over you** — what it may run without asking, its hooks, the servers it starts: ${[...say.files, ...(say.folders ?? []).map((d) => `${d}/`)].map((p) => `\`${p}\``).join(', ')}. In this room they stay as the repo has them: a write to one, yours or any command's, is refused, or undone before the next session. Where a task needs one changed, say what to change and leave it to the developer, in their own checkout.`,
  ...(aside.length === 0 ? [] : [`Before this session Briefy put the repo's own back in place of another version made in this checkout: ${aside.map((a) => `\`${a.rel}\` (kept at ${a.at})`).join(', ')}. Tell the developer.`]),
].join('\n\n');

/** **What a room's jail holds** (task rows 119 and 124): its hooks on its home (`held-hooks.ts`), and its CLI's say in the
 *  checkout — set back to the repo's own first (`set-aside.ts`), named in the room's word, then guarded, with what of it
 *  bubblewrap holds by an empty folder while it is not there. A worker's: its adapter's own hook files, where it has some
 *  (`WorkerAdapter.held`, the Codex exec worker's call hook, 2026-11-16). */
export const heldOf = (room: RoomClaim | undefined, home: string | null, w: Worktree, worker?: Pick<WorkerAdapter, 'held' | 'noTaskPort'>): Pick<JailSpec, 'guarded' | 'blanks' | 'noTaskPort'> & { readonly pinned: NonNullable<JailSpec['pinned']> } => {
  const by = room === undefined ? worker : room.door;
  const hooks = { ...heldIn(by, home), ...(by?.noTaskPort === undefined ? {} : { noTaskPort: by.noTaskPort }) };
  const say = room?.door.guarded;
  if (room === undefined || say === undefined) return hooks;
  const aside = setAsideIn(w, say);
  if (home !== null) writeMade(join(home, GUARD_NOTE), guardNote(basename(room.spawn.cli.file), say, aside));
  return { ...hooks, guarded: [...hooks.guarded, ...sayIn(say, w.path)], blanks: blanksIn(say, w.path) };
};

/** Current host policy callbacks travel through the resident link, never through an agent's environment. */
export const hostPolicyOf = (egress: Egress | undefined): Pick<SpawnOptions, 'allowHost'> => egress?.allows === undefined ? {} : { allowHost: egress.allows };

/** A claim goes on only once its checkout holds the task's brief; `undo` puts back a checkout cut for it alone. */
export const briefedThen = async <T>(dir: string, brief: string | undefined, then: () => Promise<Result<T, string>>, undo?: () => Promise<unknown>): Promise<Result<T, string>> => {
  const wrote = await writeTaskBrief(dir, brief);
  if (wrote.ok) return then();
  await undo?.();
  return err(wrote.error);
};

/** A spare moved onto the task's branch goes on only once it holds the task's brief (`pool.ts fromSpare`). */
export const briefedAt = async (at: Result<Worktree, Error>, brief: string | undefined): Promise<Result<Worktree, string>> =>
  at.ok ? briefedThen(at.value.path, brief, () => Promise.resolve(ok(at.value))) : err(at.error.message);


/** Bind an assigned spawn immediately; a warm spare binds only when it receives its first task. */
export const sessionAuthorityOf = (read: ((ref: WorkerRef) => Result<number, string>) | undefined, ref: () => WorkerRef): Pick<SpawnOptions, 'sessionAuthority'> => {
  if (read === undefined) return {};
  const initial = ref();
  let bound = initial.taskId === null ? null : { taskId: initial.taskId, decision: read(initial) };
  return { sessionAuthority: () => {
    const current = ref(), allowed = read(current);
    if (!allowed.ok) return allowed;
    if (current.taskId === null) return err(`${NATIVE_REFUSED.authority} Native worker holds no task.`);
    bound ??= { taskId: current.taskId, decision: allowed };
    if (!bound.decision.ok) return bound.decision;
    return bound.taskId === current.taskId && bound.decision.value === allowed.value ? ok(undefined) : err(`${NATIVE_REFUSED.authority} This worker's stop authority changed; only its newly resumed worker may start work.`);
  } };
};

/** Rooms retain their home; task assignments get a fresh facts directory. */
export const assignmentHome = (room: RoomClaim | undefined, leg: string): string | undefined => room === undefined ? leg : undefined;
