// ACP's native calls use the same permission classes, trace and edit snapshots as the other managed providers.
import { randomUUID } from 'node:crypto';
import { withAbort } from '../core/abort.js';
import { tryCatch } from '../core/result.js';
import { z } from 'zod';
import { resolve } from 'node:path';
import { isObject } from '../core/schema.js';
import { shownPath, type OwnCall, type OwnDoor } from './types.js';

// Installed ACP SDK (Cursor 2026.10.22): updates carry nullable partial fields; paths live in locations or diffs.
const nativeCall = z.object({
  toolCallId: z.string(), title: z.string().nullable().optional(), kind: z.string().nullable().optional(),
  status: z.string().nullable().optional(), rawInput: z.unknown().optional(), rawOutput: z.unknown().optional(),
  locations: z.array(z.object({ path: z.string() })).nullable().optional(),
  content: z.array(z.looseObject({ type: z.string(), path: z.string().optional() })).nullable().optional(),
});
type NativeCall = z.infer<typeof nativeCall>;
const choices = z.object({ options: z.array(z.object({ kind: z.string(), optionId: z.string() })) });
const permission = choices.extend({ sessionId: z.string(), toolCall: nativeCall });
/** Why a call is refused before any door is asked. */
const NO_PATH = 'Briefy could not read which file this is for, so it was not allowed', NO_ONCE = 'the CLI offers no way to allow this once, so it was not allowed';
const word = (text: string | null | undefined): string | undefined => text === null || text?.trim() === '' ? undefined : text;
const kindOf = (call: NativeCall): string => word(call.kind) ?? 'other';
const nameOf = (call: NativeCall): string => word(call.title) ?? kindOf(call);
const field = (call: NativeCall, key: string): string | undefined => isObject(call.rawInput) && typeof call.rawInput[key] === 'string' ? call.rawInput[key] : undefined;
const pathsOf = (call: NativeCall, cwd: string): readonly string[] => {
  const path = field(call, 'path');
  return [...new Set([
    ...(call.locations ?? []).map((l) => l.path),
    ...(call.content ?? []).flatMap((c) => c.type === 'diff' && c.path !== undefined ? [c.path] : []),
    ...(path === undefined ? [] : [path]),
  ].filter((path) => path.trim() !== '').map((path) => resolve(cwd, path)))];
};
const callsOf = (call: NativeCall, cwd: string): readonly OwnCall[] => {
  const command = field(call, 'command');
  if (call.kind === 'execute' || command !== undefined) return [{ kind: 'shell', command: word(command) ?? nameOf(call) }];
  switch (kindOf(call)) {
    case 'edit':
      return pathsOf(call, cwd).map((path) => ({ kind: 'edit', path }));
    case 'delete':
      return pathsOf(call, cwd).map((path) => ({ kind: 'edit', path, does: 'delete' }));
    // The protocol has no field for where a file moves to.
    case 'move':
      return pathsOf(call, cwd).map((path) => ({ kind: 'edit', path, does: { move: path } }));
    case 'read': case 'search':
      return pathsOf(call, cwd).map((path) => ({ kind: 'read', path }));
    default:
      return [{ kind: 'other', name: nameOf(call), input: call.rawInput }];
  }
};
const shown = (call: OwnCall, cwd: string): { readonly name: string; readonly input: unknown } => {
  switch (call.kind) {
    case 'read': return { name: 'read_file', input: { path: shownPath(cwd, call.path) } };
    case 'edit': return { name: 'edit', input: { path: shownPath(cwd, call.path) } };
    case 'shell': return { name: 'shell', input: { command: call.command } };
    case 'other': return { name: call.name, input: call.input };
  }
};
/** A tool of Briefy's own server, as Copilot (`briefy-git`, 1.0.127) and Cursor (`briefy: git`, 2026.10.22) title it. It
 *  goes through Briefy's dispatcher, which asks and shows it itself: here it is neither asked of nor drawn a second time
 *  (2026-12-15: a `git log` raised a card on full-auto, and Briefy's own shell was refused with "use your shell tool"). */
const OURS = /^briefy(?:-|: )([a-z_]+)(?:: \1)?$/u;
/** Briefy's own tool a call is for, as the person's rules read it (`delegate`, never `briefy: delegate`), or null. Known
 *  by the title alone, which the CLI writes: the input is the model's words, and another server's tool could claim the
 *  name there. Cursor asks as `briefy-remember: remember`, with the tool's own input under `args`. */
const oursOf = (call: NativeCall): { readonly name: string; readonly input: unknown } | null => {
  const name = OURS.exec(nameOf(call))?.[1];
  if (name === undefined) return null;
  return { name, input: field(call, 'providerIdentifier') === 'briefy' && isObject(call.rawInput) ? call.rawInput['args'] : call.rawInput };
};
/** A command or a server's tool its CLI has not said the words of yet: its row waits for them. An edit is drawn as it
 *  comes, so a change is copied before it lands. */
const unsaid = (call: NativeCall): boolean => (kindOf(call) === 'execute' || kindOf(call) === 'other') && call.status === 'pending' && isObject(call.rawInput) && Object.keys(call.rawInput).length === 0;
/** What a call answered, as words where the CLI wraps them: Copilot's `{content, …}`, Cursor's `{exitCode, stdout, stderr}`. */
const rawOf = (raw: unknown): unknown => {
  if (!isObject(raw)) return raw ?? '';
  if (Object.keys(raw).length === 0) return '';
  if (typeof raw['content'] === 'string') return raw['content'];
  return typeof raw['stdout'] === 'string' ? [raw['stdout'], raw['stderr']].filter((part) => typeof part === 'string' && part !== '').join('\n') : raw;
};
const heldIn = (block: unknown): Record<string, unknown> => (isObject(block) && isObject(block['content']) ? block['content'] : {});
const isPicture = (block: unknown): boolean => heldIn(block)['type'] === 'image';
/** A call's blocks, as words where they hold nothing else. */
const blocksOf = (blocks: readonly unknown[]): unknown => {
  const texts = blocks.map((block) => heldIn(block)['text']);
  return texts.every((text) => typeof text === 'string') ? texts.join('\n') : blocks;
};
/** A call's whole answer: its raw one, with the pictures only its blocks hold, or the blocks where the raw one is empty. */
const outputOf = (call: NativeCall): unknown => {
  const raw = rawOf(call.rawOutput), blocks = call.content ?? [];
  if (raw === '') return blocksOf(blocks);
  const pictures = blocks.filter(isPicture);
  // A raw answer in blocks of its own holds its pictures already.
  if (pictures.length === 0 || Array.isArray(raw) || (isObject(raw) && Array.isArray(raw['content']))) return raw;
  return [typeof raw === 'string' ? { type: 'text', text: raw } : raw, ...pictures];
};
/** A call its CLI says failed, or a command that ended in an exit code other than 0, which Cursor calls completed. */
const failedOf = (call: NativeCall): boolean => call.status === 'failed' || (isObject(call.rawOutput) && typeof call.rawOutput['exitCode'] === 'number' && call.rawOutput['exitCode'] !== 0);
type Tracked = { ours: boolean; asked: boolean; /** The id its CLI's hook told of it by, where that is another than the protocol's. */ told: string | null; refused: boolean; /** The calls the user said yes to while the CLI's hook waited. */ readonly granted: Set<string>; call: NativeCall; readonly rows: Map<string, string>; finished: boolean };
const keyOf = (call: OwnCall): string => call.kind === 'edit' || call.kind === 'read' ? `${call.kind}:${call.path}` : call.kind;
/** The very call a yes was for: one tool use of Cursor's reads a file and then writes it. */
const grantOf = (call: OwnCall, cwd: string): string => {
  switch (call.kind) {
    case 'shell': return JSON.stringify([call.kind, call.command]);
    case 'other': return JSON.stringify([call.kind, call.name, call.input]);
    case 'read': return JSON.stringify([call.kind, resolve(cwd, call.path)]);
    case 'edit': return JSON.stringify([call.kind, resolve(cwd, call.path), call.does]);
  }
};
/** How long a hook that told of a call waits for the protocol to name it: the two come by ways of their own. */
const MEET_MS = 250;
const ended = (call: NativeCall): boolean => call.status === 'completed' || call.status === 'failed';
const refusedBy = (options: z.infer<typeof permission>['options']): unknown => {
  const reject = options.find((option) => option.kind === 'reject_once');
  return { outcome: reject === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: reject.optionId } };
};
type AcpOwn = {
  readonly permit: (session: string | null, params: Record<string, unknown>, signal: AbortSignal) => unknown;
  /** The protocol's id of the call that the CLI's hook told of as `id`. Cursor gives the two ids of their own, so it is the
   *  one still open whose command or path is the same, and which no other hook told of; `id` itself where none is. */
  readonly idOf: (id: string, calls: readonly OwnCall[]) => Promise<string>;
  /** Calls of one tool use that the CLI's hook waits on, put to the user: null for their yes, which answers the CLI's own
   *  request for the same tool use too. */
  readonly carded: (id: string, calls: readonly OwnCall[], signal: AbortSignal) => Promise<string | null>;
  /** A command of the CLI's own that publishes, put to the user before it is sent: its row's id, open until an update ends
   *  it, or null where it has no yes. */
  readonly posting: (command: string, signal: AbortSignal) => Promise<string | null>;
  readonly observe: (update: Record<string, unknown>) => void;
  /** What an update says of a call that is not drawn here, kept until it ends for what a hook or a request says of it. */
  readonly follow: (update: Record<string, unknown>) => void;
  /** Whether an update is of a call that was refused here, and so never ran. */
  readonly refused: (update: Record<string, unknown>) => boolean;
  /** Whether an update is of a call that was asked for here. */
  readonly asked: (update: Record<string, unknown>) => boolean;
  /** Whether a call of this turn is still open: running, or waiting on its card. */
  readonly busy: () => boolean;
  readonly close: () => void;
};

/** What a permission request is answered once its turn is stopped, as the protocol has it. */
export const STOPPED = { outcome: { outcome: 'cancelled' } } as const;
/** One ledger per turn, and one for what a session asks for after its turns; never snapshot an edit first discovered after completion. */
export const acpOwn = (own: OwnDoor | undefined, cwd: string): AcpOwn => {
  const tracked = new Map<string, Tracked>(), met = new Set<() => void>();
  /** How many cards are up while the CLI's hook waits. */
  let carding = 0;
  const remember = (call: NativeCall): Tracked => {
    const state = tracked.get(call.toolCallId) ?? { ours: false, asked: false, told: null, refused: false, granted: new Set<string>(), call, rows: new Map<string, string>(), finished: false };
    state.call = { ...state.call, ...Object.fromEntries(Object.entries(call).filter(([, v]) => v !== undefined && v !== null)) };
    // Until it has a row: Cursor's first word of a call names nothing, and Copilot's ask names the tool bare.
    if (state.rows.size === 0 && !state.asked) state.ours ||= oursOf(state.call) !== null;
    tracked.set(call.toolCallId, state);
    for (const look of met) look();
    return state;
  };
  const isOf = (state: Tracked, calls: readonly OwnCall[]): boolean => {
    const keys = callsOf(state.call, cwd).map((call) => grantOf(call, cwd));
    return calls.length > 0 && calls.every((call) => keys.includes(grantOf(call, cwd)));
  };
  const openOf = (calls: readonly OwnCall[]): readonly Tracked[] => [...tracked.values()].filter((state) => !state.finished && isOf(state, calls));
  const toldOf = (id: string, calls: readonly OwnCall[]): Tracked | undefined => {
    const known = tracked.get(id) ?? [...tracked.values()].find((state) => state.told === id);
    if (known !== undefined) return known;
    const state = openOf(calls).find((open) => open.told === null);
    if (state !== undefined) state.told = id;
    return state;
  };
  const meets = async (id: string, calls: readonly OwnCall[]): Promise<Tracked | undefined> => {
    const at = toldOf(id, calls);
    if (at !== undefined) return at;
    const come = Promise.withResolvers<Tracked | undefined>(), look = (): void => { const state = toldOf(id, calls); if (state !== undefined) come.resolve(state); };
    met.add(look);
    const late = setTimeout(() => { come.resolve(undefined); }, MEET_MS);
    try { return await come.promise; } finally { clearTimeout(late); met.delete(look); }
  };
  /** A yes given while the hook waited, used up by the one request it was for. Of equal calls side by side, which hook told
   *  of which cannot be known: there a yes is any one's of them that is still open. */
  const spends = (state: Tracked, call: OwnCall): boolean => {
    const key = grantOf(call, cwd);
    return state.granted.delete(key) || (state.told !== null && openOf([call]).some((twin) => twin.told !== null && twin.granted.delete(key)));
  };
  /** A call its CLI asks for. Copilot's first word of one guesses the kind by the tool's name; the request says it: a
   *  server's tool is `other`, and a command of the CLI's own never is, whatever its title. */
  const requested = (call: NativeCall): Tracked => {
    // Cursor calls a deletion an edit as it asks.
    const deletes = call.kind === 'edit' && tracked.get(call.toolCallId)?.call.kind === 'delete', state = remember(deletes ? { ...call, kind: 'delete' } : call);
    // Asked once, it stays as the ask left it: an update after it never makes a call Briefy's own again.
    state.asked = true;
    state.ours &&= kindOf(call) === 'other';
    return state;
  };
  const start = (state: Tracked): void => {
    if (state.finished || state.ours || own === undefined) return;
    const done = ended(state.call);
    for (const call of callsOf(state.call, cwd)) {
      if (done && call.kind === 'edit') continue;
      const key = keyOf(call);
      if (state.rows.has(key)) continue;
      const id = state.rows.size === 0 ? state.call.toolCallId : `${state.call.toolCallId}:${String(state.rows.size)}`;
      state.rows.set(key, id);
      own.seen(id, call, shown(call, cwd));
    }
  };
  const finish = (state: Tracked, output: unknown, o: { readonly failed: boolean; readonly refused?: boolean }): void => {
    if (state.finished) return;
    state.finished = true;
    state.refused = o.refused === true;
    for (const id of state.rows.values()) own?.said(id, output, o.failed, o.refused);
  };
  /** Why the user's door has a no for one of `calls`, each asked of on its row. */
  const asked = async (state: Pick<Tracked, 'rows'>, calls: readonly OwnCall[], signal: AbortSignal): Promise<string | null> => {
    const [first] = state.rows.values();
    for (const call of calls) {
      const refusal = await own?.permit(call, signal, state.rows.get(keyOf(call)) ?? first) ?? null;
      if (refusal !== null) return refusal;
    }
    return null;
  };
  const decide = async (state: Tracked, signal: AbortSignal): Promise<string | null> => {
    if (own === undefined) return 'ACP has no permission door';
    // The person's own rules first, for Briefy's tools too: its dispatcher asks the dial, never them.
    const ours = oursOf(state.call);
    const no = await own.forbid(ours?.name ?? nameOf(state.call), ours === null ? state.call.rawInput : ours.input);
    if (no === null && state.ours) return null;
    // Refused here, Briefy's dispatcher never hears of it, so this door shows it.
    state.ours = false;
    start(state);
    if (no !== null) return no;
    return asked(state, callsOf(state.call, cwd).filter((call) => !spends(state, call)), signal);
  };
  /** A call no door can be asked of, refused and drawn by the name its CLI gave it. */
  const unread = (state: Tracked, why: string, options: z.infer<typeof permission>['options']): unknown => {
    start(state);
    if (state.rows.size === 0) {
      const { toolCallId: id, rawInput: input } = state.call, name = nameOf(state.call);
      state.rows.set(name, id);
      own?.seen(id, { kind: 'other', name, input }, { name, input });
    }
    finish(state, why, { failed: true, refused: true });
    return refusedBy(options);
  };
  /** The door's word on a call, or the stop where that comes first: an agent waits for this answer before it ends. */
  const settled = async (state: Tracked, o: { readonly options: z.infer<typeof permission>['options']; readonly once: string }, signal: AbortSignal): Promise<unknown> => {
    const said = await tryCatch(() => withAbort(decide(state, signal), signal));
    if (signal.aborted) return STOPPED;
    const no = said.ok ? said.value : said.error.message;
    if (no === null) return { outcome: { outcome: 'selected', optionId: o.once } };
    finish(state, no, { failed: true, refused: true });
    // This one call is refused, and the answer goes on: `cancelled` says the person stopped the whole turn.
    return refusedBy(o.options);
  };
  const answered = (state: Tracked, options: z.infer<typeof permission>['options'], signal: AbortSignal): unknown => {
    if (state.finished || ended(state.call)) return refusedBy(options);
    const once = options.find((option) => option.kind === 'allow_once');
    if (callsOf(state.call, cwd).length === 0) return unread(state, NO_PATH, options);
    return once === undefined ? unread(state, NO_ONCE, options) : settled(state, { options, once: once.optionId }, signal);
  };
  return {
    permit: (session, params, signal) => {
      if (params['sessionId'] !== session || signal.aborted || own === undefined) return STOPPED;
      const p = permission.safeParse(params);
      // One call refused, as `settled` does: the turn goes on.
      if (!p.success) return refusedBy(choices.safeParse(params).data?.options ?? []);
      return answered(requested(p.data.toolCall), p.data.options, signal);
    },
    carded: async (id, calls, signal) => {
      if (own === undefined) return 'ACP has no permission door';
      const state = await meets(id, calls);
      carding += 1;
      const said = await tryCatch(() => withAbort(asked(state ?? { rows: new Map() }, calls, signal), signal));
      carding -= 1;
      const no = said.ok ? said.value : said.error.message;
      // One the protocol has not named gets no yes ahead: its own request is asked of again.
      if (state === undefined) return no;
      if (no === null) for (const call of calls) state.granted.add(grantOf(call, cwd));
      // Drawn as refused where it has a row and no equal call is open; else its CLI's own word on it is still to come.
      else if (state.rows.size > 0 && (state.told === null || openOf(calls).length === 1)) finish(state, no, { failed: true, refused: true });
      return no;
    },
    posting: async (command, signal) => {
      if (own === undefined) return null;
      const id = randomUUID(), state = remember({ toolCallId: id, title: command, kind: 'execute', rawInput: { command } });
      start(state);
      const said = await tryCatch(() => withAbort(own.permit({ kind: 'shell', command, asYou: true }, signal, id, { reason: '', person: true }), signal)), no = said.ok ? said.value : said.error.message;
      if (no === null) return id;
      finish(state, no, { failed: true, refused: true });
      return null;
    },
    observe: (update) => {
      if (update['sessionUpdate'] !== 'tool_call' && update['sessionUpdate'] !== 'tool_call_update') return;
      const p = nativeCall.safeParse(update);
      if (!p.success) return;
      const state = remember(p.data);
      // Cursor's first word of a command is `Terminal` with an empty input, and the command comes in its next one.
      if (!unsaid(state.call)) start(state);
      if (ended(state.call)) finish(state, outputOf(state.call), { failed: failedOf(state.call) });
    },
    idOf: async (id, calls) => (await meets(id, calls))?.call.toolCallId ?? id,
    follow: (update) => {
      const p = nativeCall.safeParse(update);
      if (!p.success || own === undefined) return;
      if (ended(remember(p.data).call)) tracked.delete(p.data.toolCallId);
    },
    refused: ({ toolCallId: id }) => typeof id === 'string' && tracked.get(id)?.refused === true,
    asked: ({ toolCallId: id }) => typeof id === 'string' && tracked.get(id)?.asked === true,
    busy: () => carding > 0 || [...tracked.values()].some((state) => !state.finished),
    close: () => {
      for (const state of tracked.values()) finish(state, 'ACP turn ended before the tool completed', { failed: true });
      tracked.clear();
    },
  };
};
