// **What the daemon answers a session with no sandbox** (`workers/keeper-callbacks.ts`): why Briefy asks about a call before
// the CLI's own permission mode decides it, and each push git starts. A push that a command names is asked about once, in
// the CLI's own prompt for that command.
import { NOT_SHOWN, shownAddress } from '../core/git-address.js';
import { fields } from '../core/json.js';
import { tryCatch } from '../core/result.js';
import { within } from '../core/time.js';
import type { OwnCall } from '../providers/types.js';
import type { PermissionRequest } from '../workers/adapter.js';
import { describePermission } from '../workers/describe.js';
import { eachSaid, whyAll, type CallSaid, type RoomPush, type SessionCall, type StartedPush } from '../workers/session-calls.js';
import type { SessionLaunch } from '../workers/sandbox-for.js';
import { forcedSaid, pushNamed, replacedBy, spends, type Named } from './named-push.js';
import type { Push } from './push-ask.js';
import { commandIn, digestOf, personal, readAs, refusalOf, requestOf, unsigned, weighSession, workerLaunch } from './worker-launch.js';

/** What a command names is read while its hook waits, which gives up at three seconds. */
const NAMING_MS = 1500;
const UNANSWERED = 'not run: the question about it was not answered. Try it again to be asked again.';
const NOT_ANSWERED = 'not pushed: the question about it was not answered. Push again to be asked again.';

/** A push as its holder told of it, with the refs it replaces commits at. */
const toldOf = async ({ at, remote, url, refs }: StartedPush): Promise<{ readonly push: Push; readonly replaced: readonly string[] }> => {
  const push = { at, remote, url, refs, to: url ?? NOT_SHOWN };
  return { push, replaced: await replacedBy(push) };
};
/** Its request. Only the holder has the address as git has it, so what tells it from another is the holder's word. */
const askedOf = (push: Push, replaced: readonly string[], { exact }: StartedPush): PermissionRequest => ({ ...requestOf(push, { replaced, run: null }), exact });

/** The push that the command last asked about names. `allowed`: on Briefy's own card for the command. */
type Asked = { readonly id: string; readonly log: string; readonly command: string; readonly push: Named; allowed: boolean };

/** A call as Briefy's own card says it. */
const cardOf = (call: OwnCall, cwd: string): PermissionRequest =>
  call.kind === 'shell' ? describePermission('Bash', { command: call.command }, cwd)
    : call.kind === 'read' ? readAs(call.path, cwd)
      : call.kind === 'edit' ? describePermission('Edit', { file_path: call.path }, cwd) : describePermission(call.name, fields(call.input), cwd);

const callsOf: SessionLaunch['session'] = ({ cwd, reads, permit, told: heard }) => {
  const reading = weighSession(cwd);
  /** What cannot be read is the CLI's to decide. */
  const weigh = async (call: OwnCall): ReturnType<typeof reading> => { const read = await tryCatch(() => reading(call)); return read.ok ? read.value : null; };
  let asked: Asked | null = null;
  type Found = { readonly call: OwnCall; readonly why: string; readonly push: Named | null };
  /** Why Briefy asks about a call, with the push it names. The next command ends the yes to the one before it. */
  const whyOf = async (call: OwnCall): Promise<Found | null> => {
    if (call.kind === 'shell') asked = null;
    const weighed = await weigh(call);
    if (weighed === null) return null;
    const push = call.kind === 'shell' ? await within(pushNamed(call.command, cwd), NAMING_MS) : null;
    return { call, push, why: push === null ? weighed.why : `${weighed.why}, to ${shownAddress(push.to) ?? NOT_SHOWN}${forcedSaid(push)}` };
  };
  type By = Pick<SessionCall, 'id' | 'log'>;
  const keep = (found: readonly Found[], by: By, { allowed }: Pick<Asked, 'allowed'>): void => {
    for (const { call, push } of found) if (push !== null && call.kind === 'shell') asked = { ...by, command: call.command, push, allowed };
  };
  /** The question on one card of Briefy's, which the call waits for. The card says each thing the call does that is asked about. */
  const onCard = async (found: readonly [Found, ...Found[]], by: By, signal: AbortSignal | undefined): Promise<CallSaid> => {
    const cardFor = ({ call, why, push }: Found): { readonly req: PermissionRequest; readonly exact: string } => {
      const req = cardOf(call, cwd), command = commandIn(req);
      return { req: personal(command === null ? req : unsigned(req, command), why), exact: digestOf(command ?? JSON.stringify(req.input), push?.to ?? null) };
    };
    const [first, ...more] = found, one = cardFor(first), each = [one, ...more.map(cardFor)];
    const all = (key: 'what' | 'blastRadius'): string => [...new Set(each.map(({ req }) => req[key]))].join(' · ');
    const put = { ...one.req, what: all('what'), blastRadius: all('blastRadius'), reversible: each.every(({ req }) => req.reversible), lasts: undefined, exact: each.map(({ exact }) => exact).join(' ') };
    const said = await permit?.(put, signal ?? new AbortController().signal, { here: true });
    if (said !== 'allow') return { refused: said === 'deny' ? 'denied by user' : UNANSWERED };
    keep(found, by, { allowed: true });
    return null;
  };
  /** Whether this push is the one a command names that the user allowed, in the CLI's prompt for it (`byUser`: that call) or
   *  on Briefy's card, and that still runs. What a hook, a rule or a mode allowed was not the user's answer. The yes is taken
   *  while it is read, so two pushes at once are never both let go on it, and it ends with the command. */
  const named = async (push: Push, { replaced, byUser }: { readonly replaced: readonly string[]; readonly byUser: string | null }): Promise<boolean> => {
    const given = asked;
    if (given === null) return false;
    asked = null;
    const runs = reads.record === undefined || await reads.record.runs(given.log, given.id), allowed = given.allowed || byUser === given.id;
    if (runs && allowed && await spends(new Map([[given.id, given.push]]), push, replaced)) return true;
    // Once one is asked about for itself while the command runs, a later word of the CLI's changes nothing.
    if (!runs || allowed) asked ??= given;
    return false;
  };
  return {
    asks: async ({ tool, input, id, log }) => {
      const calls = reads.callsIn(tool, input, log);
      // Its card names the push, once the hook knows to wait for it.
      if (reads.record === undefined) {
        if (calls.some(({ kind }) => kind === 'shell')) asked = null;
        const found = await eachSaid(calls, weigh);
        return found.length === 0 ? null : whyAll(found);
      }
      const found = await eachSaid(calls, whyOf);
      if (found.length === 0) return null;
      keep(found, { id, log }, { allowed: false });
      return whyAll(found);
    },
    card: async ({ tool, input, id, log }, signal) => {
      const [first, ...more] = await eachSaid(reads.callsIn(tool, input, log), whyOf);
      return first === undefined ? null : onCard([first, ...more], { id, log }, signal);
    },
    // A yes on Briefy's card has no record that says its command is over, so it ends with the turn at the latest.
    told: (news) => { if (reads.record === undefined && (news.kind === 'ended' || news.kind === 'asked')) asked = null; return heard(news); },
    push: async (told, signal) => {
      const { push, replaced } = await toldOf(told);
      if (told.whole && await named(push, { replaced, byUser: told.allowed })) return null;
      const said = await permit?.(askedOf(push, replaced, told), signal ?? new AbortController().signal, { here: true });
      return said === 'allow' ? null : said === 'deny' ? 'not pushed: denied by user' : NOT_ANSWERED;
    },
    ...(permit === undefined ? {} : { permit: async (req, signal, how) => {
      const command = commandIn(req), named = command !== null && asked?.command === command ? asked : null;
      const said = await permit(command === null ? req : { ...unsigned(req, command), exact: digestOf(command, named?.push.to ?? null) }, signal, how);
      if (named !== null && said === 'allow') named.allowed = true;
      return said;
    } }),
  };
};

/** A push of a program that a closed session left running: its own question each time, whatever the dial, since no command
 *  of a session is there to name it. */
const leftOf: SessionLaunch['left'] = (onPermission): RoomPush => async (told, signal) => {
  const { push, replaced } = await toldOf(told);
  return refusalOf(await onPermission(personal(askedOf(push, replaced, told)), signal));
};

/** What the pool starts the user's own work with where it runs with no sandbox: a worker, and a session. */
export const openLaunch: SessionLaunch = { ...workerLaunch, session: callsOf, left: leftOf };
