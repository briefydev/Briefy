// **The calls of a Codex worker with no Briefy sandbox** (`codex-open.ts`). Codex's own approval policy and sandbox decide each
// one, and what Codex asks is the person's to answer. Before that Briefy asks at what it asks about whatever a CLI's own
// check makes of it (`SpawnOptions.asYou`), through Codex's call hook; a yes there answers Codex for the same call too.
import { isObject } from '../core/schema.js';
import { tryCatch } from '../core/result.js';
import { named } from '../providers/command-actions.js';
import type { OwnCall } from '../providers/types.js';
import { denialOf, type PermissionRequest, type SpawnOptions } from './adapter.js';
import type { AsksFirst, HeldCall } from './codex-hooks.js';
import { describePermission } from './describe.js';
import { MORE_ACCESS, NOT_EDITED, shownOf, type Holder } from './native-asks.js';

type Params = Readonly<Record<string, unknown>>;

/** A call as Briefy weighs one of a CLI whose own check decides. */
const weighed = ([name, input]: HeldCall): OwnCall => {
  const [, said] = shownOf([name, input]);
  if (name === 'Bash') return { kind: 'shell', command: named(said['command']) ?? '', asYou: true };
  return name === 'Edit' ? { kind: 'edit', path: named(said['file_path']) ?? '' } : { kind: 'other', name, input };
};

/** The host a command is held at the network for, where that is what Codex asks about. */
const hostOf = ({ networkApprovalContext: network }: Params): string | null => (isObject(network) ? named(network['host']) ?? 'a host it does not name' : null);
/** What more than its sandbox gives a command asks to have, or null. */
const moreFor = ({ additionalPermissions: more }: Params): string | null => ((more ?? null) === null ? null : `it wants more access: ${JSON.stringify(more)}`);
/** Codex's plain ask about a call, which says nothing that a card of Briefy's for the same call did not. */
const plain = (params: Params): boolean => (params['approvalId'] ?? null) === null && moreFor(params) === null && hostOf(params) === null;
/** What Codex asks, with its reason. */
const reasoned = (req: PermissionRequest, params: Params): PermissionRequest => {
  const host = hostOf(params), until = req.tool === MORE_ACCESS ? 'until this turn ends' : null;
  const said = [host === null ? null : `it wants to reach ${host}`, moreFor(params), named(params['reason']), until].filter((part) => part !== null);
  return said.length === 0 ? req : { ...req, what: `${req.what} (${said.join('; ')})` };
};
/** A card for one file of a patch that changes several names the others: Codex asks about them as one. */
const inPatch = (req: PermissionRequest, call: HeldCall, calls: readonly HeldCall[]): PermissionRequest => {
  const others = calls.filter((one) => one !== call).map((one) => named(shownOf(one)[1]['file_path'])).filter((file) => file !== null);
  return others.length === 0 ? req : { ...req, what: `${req.what}, in one patch with ${others.join(', ')}` };
};
/** What a yes on Briefy's own card also answers, said in its reach. */
const alsoAnswers = (tool: string): string => `; a yes also lets Codex ${tool === 'Bash' ? 'run this command' : 'make this change'} as it asked to, outside its own sandbox where it asks for that`;
const FOR_SESSION = 'acceptForSession';
/** What such a yes covers, by the kind of call; Codex takes one for no other kind. */
const COVERS: ReadonlyMap<string, string> = new Map([['Bash', 'this same command'], ['Edit', 'edits of these files']]);
/** What a yes for the session covers; none where Codex takes none. A yes that stands longer is a rule of the user's own Codex. */
const lasting = (req: PermissionRequest, params: Params): PermissionRequest['lasts'] => {
  const offered = params['availableDecisions'], host = hostOf(params);
  const covers = host === null ? COVERS.get(req.tool) : `any command that reaches ${host}`;
  if (covers === undefined || (Array.isArray(offered) && !offered.includes(FOR_SESSION))) return undefined;
  return { session: `${covers}, until this worker’s session ends; an answer that stands longer is given in your own Codex` };
};

export type OpenCalls = {
  /** Asked before Codex's own check. */
  readonly first: AsksFirst;
  /** What Codex itself asks. */
  readonly rules: NonNullable<Holder['rules']>;
  /** A call is over, or every one. */
  readonly ended: (id?: string) => void;
};

export const openCalls = (o: SpawnOptions, asYou: NonNullable<SpawnOptions['asYou']>): OpenCalls => {
  /** The calls the person allowed on Briefy's cards, every part of them: the yes answers Codex's first ask of the same call,
   *  where it is a plain one. A part that was on no card is Codex's to ask about. */
  const cleared = new Set<string>();
  /** A call Briefy could not weigh is asked about. */
  const asksFirst = async (id: string, call: OwnCall): Promise<boolean> => { const read = await tryCatch(() => asYou.first(id, call, false)); return !read.ok || read.value; };
  const requestOf = (call: HeldCall, id: string | undefined): PermissionRequest => ({ ...describePermission(...shownOf(call), o.cwd, o.jail), cliDecidesNow: true, ...(id === undefined ? {} : { callId: id }) });
  /** One call put to the person: why it does not run, or null, and whether the yes is for the session. */
  const put = async (call: HeldCall, req: PermissionRequest, signal: AbortSignal | undefined, also = ''): Promise<{ readonly why: string | null; readonly session: boolean }> => {
    const asked = await asYou.asked(weighed(call), req), said = await o.onPermission({ ...asked, blastRadius: `${asked.blastRadius}${also}` }, signal);
    return { why: typeof said === 'object' && 'edit' in said ? NOT_EDITED : denialOf(said), session: said === 'session' };
  };
  return {
    first: async (calls, { id, signal }) => {
      const asks = await Promise.all(calls.map((call) => asksFirst(id ?? '', weighed(call)))), whole = asks.length > 0 && asks.every(Boolean);
      for (const call of calls.filter((_, i) => asks[i] === true)) {
        const { why } = await put(call, requestOf(call, id), signal, whole ? alsoAnswers(call[0]) : '');
        if (why !== null) return why;
      }
      if (whole && id !== undefined) cleared.add(id);
      return null;
    },
    rules: async (calls, { item, signal, params }) => {
      const had = cleared.delete(item);
      if (had && plain(params)) return { why: null };
      let forSession = true;
      for (const call of calls) {
        const req = requestOf(call, item), { why, session } = await put(call, { ...reasoned(inPatch(req, call, calls), params), lasts: lasting(req, params) }, signal);
        if (why !== null) return { why };
        forSession &&= session;
      }
      return { why: null, ...(forSession ? { session: true as const } : {}) };
    },
    ended: (id) => { if (id === undefined) cleared.clear(); else cleared.delete(id); asYou.ended(id); },
  };
};
