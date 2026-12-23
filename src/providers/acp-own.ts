// ACP's native calls use the same permission classes, trace and edit snapshots as the other managed providers.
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
const permission = z.object({
  sessionId: z.string(), toolCall: nativeCall,
  options: z.array(z.object({ kind: z.string(), optionId: z.string() })),
});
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
    case 'edit': case 'delete': case 'move':
      return pathsOf(call, cwd).map((path) => ({ kind: 'edit', path }));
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
const outputOf = (call: NativeCall): unknown => {
  const raw = call.rawOutput;
  if (!isObject(raw)) return raw ?? call.content ?? '';
  if (typeof raw['content'] === 'string') return raw['content'];
  return typeof raw['stdout'] === 'string' ? [raw['stdout'], raw['stderr']].filter((part) => typeof part === 'string' && part !== '').join('\n') : raw;
};
type Tracked = { ours: boolean; asked: boolean; call: NativeCall; readonly rows: Map<string, string>; finished: boolean };
const keyOf = (call: OwnCall): string => call.kind === 'edit' || call.kind === 'read' ? `${call.kind}:${call.path}` : call.kind;
const ended = (call: NativeCall): boolean => call.status === 'completed' || call.status === 'failed';
const refusedBy = (options: z.infer<typeof permission>['options']): unknown => {
  const reject = options.find((option) => option.kind === 'reject_once');
  return { outcome: reject === undefined ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: reject.optionId } };
};
type AcpOwn = {
  readonly permit: (session: string | null, params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>;
  readonly observe: (update: Record<string, unknown>) => void;
  /** Whether a call of this turn is still open: running, or waiting on its card. */
  readonly busy: () => boolean;
  readonly close: () => void;
};

/** What a permission request is answered once its turn is stopped, as the protocol has it. */
export const STOPPED = { outcome: { outcome: 'cancelled' } } as const;
/** One ledger per turn; never snapshot an edit first discovered after completion. */
export const acpOwn = (own: OwnDoor | undefined, cwd: string): AcpOwn => {
  const tracked = new Map<string, Tracked>();
  const remember = (call: NativeCall): Tracked => {
    const state = tracked.get(call.toolCallId) ?? { ours: false, asked: false, call, rows: new Map<string, string>(), finished: false };
    state.call = { ...state.call, ...Object.fromEntries(Object.entries(call).filter(([, v]) => v !== undefined && v !== null)) };
    // Until it has a row: Cursor's first word of a call names nothing, and Copilot's ask names the tool bare.
    if (state.rows.size === 0 && !state.asked) state.ours ||= oursOf(state.call) !== null;
    tracked.set(call.toolCallId, state);
    return state;
  };
  /** A call its CLI asks for. Copilot's first word of one guesses the kind by the tool's name; the request says it: a
   *  server's tool is `other`, and a command of the CLI's own never is, whatever its title. */
  const requested = (call: NativeCall): Tracked => {
    const state = remember(call);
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
  const finish = (state: Tracked, output: unknown, o: { readonly failed: boolean }): void => {
    if (state.finished) return;
    state.finished = true;
    for (const id of state.rows.values()) own?.said(id, output, o.failed);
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
    for (const call of callsOf(state.call, cwd)) {
      const refusal = await own.permit(call, signal, state.rows.get(keyOf(call)));
      if (refusal !== null) return refusal;
    }
    return null;
  };
  /** The door's word on a call, or the stop where that comes first: an agent waits for this answer before it ends. */
  const settled = async (state: Tracked, o: { readonly options: z.infer<typeof permission>['options']; readonly once: string }, signal: AbortSignal): Promise<unknown> => {
    const said = await tryCatch(() => withAbort(decide(state, signal), signal));
    if (signal.aborted) return STOPPED;
    if (!said.ok) throw said.error;
    if (said.value === null) return { outcome: { outcome: 'selected', optionId: o.once } };
    finish(state, said.value, { failed: true });
    // This one call is refused, and the answer goes on: `cancelled` says the person stopped the whole turn.
    return refusedBy(o.options);
  };
  return {
    permit: async (session, params, signal) => {
      const p = permission.safeParse(params);
      if (!p.success || p.data.sessionId !== session || signal.aborted || own === undefined) return STOPPED;
      const state = requested(p.data.toolCall);
      const calls = callsOf(state.call, cwd);
      const once = p.data.options.find((option) => option.kind === 'allow_once');
      if (state.finished || ended(state.call) || calls.length === 0 || once === undefined) return STOPPED;
      return settled(state, { options: p.data.options, once: once.optionId }, signal);
    },
    observe: (update) => {
      if (update['sessionUpdate'] !== 'tool_call' && update['sessionUpdate'] !== 'tool_call_update') return;
      const p = nativeCall.safeParse(update);
      if (!p.success) return;
      const state = remember(p.data);
      // Cursor's first word of a command is `Terminal` with an empty input, and the command comes in its next one.
      if (!unsaid(state.call)) start(state);
      if (ended(state.call)) finish(state, outputOf(state.call), { failed: state.call.status === 'failed' });
    },
    busy: () => [...tracked.values()].some((state) => !state.finished),
    close: () => {
      for (const state of tracked.values()) finish(state, 'ACP turn ended before the tool completed', { failed: true });
      tracked.clear();
    },
  };
};
