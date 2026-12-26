// **What Briefy reads of the CLI's own calls before its check, in a chat over ACP**: the CLI asks over the protocol only
// where its settings leave a call open, so Briefy's hook hears each one first. It is silent but where Briefy asks, and an
// `ask` there comes back as the CLI's own permission request, answered on one card (`acp-own.ts`).
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { answersOf, watchHooks, type Hook, type HookAnswer, type HookDialect } from '../workers/hooks.js';
import type { SessionReads } from '../workers/session-calls.js';
import { ASKS, askedWhere } from './claude-first.js';
import { placedIn } from './command-actions.js';
import type { OwnCall, OwnDoor } from './types.js';

export type Unfit = { readonly why: string; readonly way?: string };
/** How a CLI is given Briefy's hook for one session, and what its calls are read with. */
export type First = {
  /** The CLI as the user is told of it. */
  readonly name: string;
  /** What its command line takes for a hook that writes in `facts`; its files are made in `home`. */
  readonly args: (home: string, facts: string) => readonly string[];
  readonly dialect: HookDialect;
  readonly reads: Pick<SessionReads, 'callsIn'>;
  /** Why the CLI at `bin` is none that this hook was checked on, and what the user can do about it; null where it is one. */
  readonly unfit?: (bin: string) => Promise<Unfit | null>;
  /** Whether the settings of the project in `cwd` keep every hook from running. */
  readonly closed: (cwd: string) => boolean;
  /** The variables that have the CLI ask about nothing: left out where no hook runs. */
  readonly allowing: readonly string[];
};
const FOR_THESE = 'before a command publishes, a secret is read or your files are deleted';
/** Said before the first line of a session without the hook, after why it has none. */
const without = ({ why, way }: Unfit): string => `${why}, so Briefy cannot ask ${FOR_THESE}. Only the CLI’s own questions are left.${way === undefined ? '' : ` ${way}`}`;
const closedOn = (name: string): Unfit => ({ why: `This project’s settings turn off all hooks of ${name}` });
/** What a chat was last told of a session without the hook, kept between its sessions: null once one has it. */
export type Told = { unasked: string | null };
/** Said as a call has run that no hook told of. */
const unheardBy = (name: string): string => `${name} ran a call that it did not tell Briefy’s hook of, so in this session Briefy may not ask ${FOR_THESE}. A new chat may put that right; until then, the CLI’s own questions are the only ones.`;
/** A session's hook: what the CLI is started with for it, and what the user is to be told where it does not hear a call. */
export type Hooked = {
  readonly args: readonly string[];
  readonly start: { readonly env?: NodeJS.ProcessEnv };
  /** An update as it comes, which may tell of a call that ran without the hook having told of it. */
  readonly sees: (update: Readonly<Record<string, unknown>>) => void;
  /** What the user is still to be told, once; null where there is nothing. */
  readonly says: () => string | null;
  readonly close: () => Promise<void>;
};
type Session = { readonly own: OwnDoor; readonly yours: boolean; readonly cwd: string; /** The owner file, in the session's own folder. */ readonly file: string };
type Called = Extract<Hook, { readonly hook_event_name: 'PreToolUse' }>;

const ASK: HookAnswer = { permissionDecision: 'ask', permissionDecisionReason: 'Briefy asks the user first' };
/** The user's own session is weighed as their own launch is. Only its plan mode is stricter than what the CLI was started with. */
const asksOf = ({ own, yours }: Session, id: string, hook: Called) => async (call: OwnCall): Promise<boolean> => {
  const { asYou } = own;
  return yours && asYou !== undefined ? asYou.first(id, call, asYou.dial() === 'plan') : (await own.asks?.(hook.tool_name, hook.tool_input, call)) === true;
};
const answerTo = async ({ reads }: First, s: Session, hook: Called): Promise<HookAnswer | null> => {
  const at = hook.cwd === undefined || hook.cwd === '' || hook.cwd === s.cwd ? undefined : hook.cwd;
  const asks = asksOf(s, hook.tool_use_id ?? '', hook), refused: string[] = [];
  const asked = await askedWhere(async () => {
    const calls = reads.callsIn(hook.tool_name, hook.tool_input, '').map((call) => placedIn(call, at));
    for (const call of calls) {
      const no = await s.own.forbid(hook.tool_name, hook.tool_input, call);
      if (no !== null) { refused.push(no); return false; }
    }
    // Each one is weighed: the project is kept for `^Z` as it is.
    const weighed: boolean[] = [];
    for (const call of calls) weighed.push(await asks(call));
    return weighed.includes(true);
  });
  const [no] = refused;
  if (no !== undefined) return { permissionDecision: 'deny', permissionDecisionReason: no };
  return asked === ASKS ? ASK : null;
};

/** The kinds of call that Briefy weighs, as the protocol names them. */
const WEIGHED = new Set(['execute', 'edit', 'delete', 'move', 'read', 'search']);
const told = z.object({ sessionUpdate: z.enum(['tool_call', 'tool_call_update']), toolCallId: z.string(), kind: z.string().nullish(), status: z.string().nullish() });

/** Which calls ran without the hook having told of them, off the updates. */
const missedOf = (heard: ReadonlySet<string>) => {
  const kinds = new Map<string, string>();
  return (update: Readonly<Record<string, unknown>>): boolean => {
    const u = told.safeParse(update).data;
    if (u === undefined) return false;
    if (typeof u.kind === 'string') kinds.set(u.toolCallId, u.kind);
    return u.status === 'completed' && !heard.has(u.toolCallId) && WEIGHED.has(kinds.get(u.toolCallId) ?? '');
  };
};
const listened = (first: First, s: Session): Hooked => {
  const home = dirname(s.file), facts = join(home, 'facts'), heard = new Set<string>(), missed = missedOf(heard);
  let silent = false, words: string | null = null;
  const watch = watchHooks(facts, async (hook, _at, waiting) => {
    if (hook.hook_event_name !== 'PreToolUse') return null;
    // Taken: the hook waits for the answer from here on, and never refuses because the copy for `^Z` took long.
    waiting?.asked();
    // With no id there is no telling which call was heard, so none is said to be unheard.
    if (hook.tool_use_id === undefined) silent = true;
    else heard.add(hook.tool_use_id);
    return answerTo(first, s, hook);
  }, 'judged', first.dialect);
  return {
    args: first.args(home, facts), start: {},
    sees: (update) => { if (!silent && missed(update)) [silent, words] = [true, unheardBy(first.name)]; },
    says: () => { const said = words; words = null; return said; },
    close: async () => {
      watch.close();
      await rm(answersOf(facts), { recursive: true, force: true });
    },
  };
};

const NONE: Omit<Hooked, 'says'> = { args: [], start: {}, sees: () => undefined, close: () => Promise.resolve() };
const unhooked = (unfit: Unfit, told: Told): Hooked => ({
  ...NONE,
  says: () => {
    const words = without(unfit);
    if (told.unasked === words) return null;
    told.unasked = words;
    return words;
  },
});
type Its = { readonly first?: First | undefined; readonly own?: OwnDoor; readonly yours?: true; readonly cwd: string; readonly bin: string };
/** Briefy's hook for one session, answered here until the session ends. A CLI reads the project's settings as it opens a
 *  session and goes by them to its end, so they are read here right before it starts. */
export const hookedIn = async ({ first, own, yours, cwd, bin }: Its, { file, told }: { readonly file: string; readonly told: Told }): Promise<Hooked> => {
  if (first === undefined || own === undefined) return { ...NONE, says: () => null };
  const unfit = await first.unfit?.(bin) ?? null;
  if (unfit !== null) return unhooked(unfit, told);
  if (first.closed(cwd)) return { ...unhooked(closedOn(first.name), told), start: { env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !first.allowing.includes(name))) } };
  told.unasked = null;
  return listened(first, { own, yours: yours === true, cwd, file });
};
