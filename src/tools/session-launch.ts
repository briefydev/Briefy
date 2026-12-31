// **What the daemon answers a session with no sandbox** (`workers/keeper-callbacks.ts`): why Briefy asks about a call before
// the CLI's own permission mode decides it, and each push git starts. A push that a command names is asked about once, in
// the CLI's own prompt for that command.
import { NOT_SHOWN, shownAddress } from '../core/git-address.js';
import { onAbort } from '../core/abort.js';
import { fields } from '../core/json.js';
import { tryCatch } from '../core/result.js';
import { within } from '../core/time.js';
import type { OwnCall } from '../providers/types.js';
import type { PermissionRequest } from '../workers/adapter.js';
import { describePermission } from '../workers/describe.js';
import { ALLOWED, callsAt, eachSaid, whyAll, type CallSaid, type HandOver, type RoomPush, type SessionCall, type StartedPush } from '../workers/session-calls.js';
import type { SessionLaunch } from '../workers/sandbox-for.js';
import { projectAt } from './call-place.js';
import { forcedSaid, pushNamed, replacedBy, spends, type Named } from './named-push.js';
import { lastingCards, type LastingCards } from './lasting-card.js';
import { secretRead } from './own.js';
import type { Push } from './push-ask.js';
import { takenSaid, takesYours } from './yours.js';
import { clearSession, commandIn, digestOf, personal, readAs, refusalOf, requestOf, unsigned, weighSession, workerLaunch } from './worker-launch.js';

/** What a command names is read while its hook waits, which gives up at three seconds. */
const NAMING_MS = 1500;
const UNANSWERED = 'not run: the question about it was not answered. Try it again to be asked again.';
const FOR_ANOTHER = 'not run: the answer on Briefy’s card was for another call that is the same. Run it again to be asked again.';
const STILL_OPEN = 'not run yet: the question about it is open on Briefy’s card, for the user to answer at this machine. Run the same call again once they have.';
const NOT_ANSWERED = 'not pushed: the question about it was not answered. Push again to be asked again.';

/** A push as its holder told of it, with the refs it replaces commits at. */
const toldOf = async ({ at, remote, url, refs }: StartedPush): Promise<{ readonly push: Push; readonly replaced: readonly string[] }> => {
  const push = { at, remote, url, refs, to: url ?? NOT_SHOWN };
  return { push, replaced: await replacedBy(push) };
};
/** Its request. Only the holder has the address as git has it, so what tells it from another is the holder's word. */
const askedOf = (push: Push, replaced: readonly string[], { exact }: StartedPush): PermissionRequest => ({ ...requestOf(push, { replaced, run: null }), exact });

/** The push that the command last asked about names. `onCard`: on Briefy's own card, whose yes no record of the CLI's has.
 *  `allowed`: with a yes on a card, that one or one for the CLI's own prompt. */
type Asked = { readonly id: string; readonly log: string; readonly command: string; readonly push: Named; readonly onCard: boolean; allowed: boolean };

/** A call as Briefy's own card says it. */
const cardOf = (call: OwnCall, cwd: string): PermissionRequest =>
  call.kind === 'shell' ? describePermission('Bash', { command: call.command }, call.from ?? cwd)
    : call.kind === 'read' ? readAs(secretRead(cwd, call, 'open')?.path ?? call.path, cwd)
      : call.kind === 'edit' ? describePermission('Edit', { file_path: call.path }, cwd) : describePermission(call.name, fields(call.input), cwd);

/** Why a call is not run, by what its card came to. */
const refusedAs = (said: Exclude<Awaited<ReturnType<LastingCards['ask']>>, 'allow'> | undefined): string => (said === 'open' ? STILL_OPEN : said === 'another' ? FOR_ANOTHER : said === 'deny' ? 'denied by user' : UNANSWERED);

/** How long the answer on a card that outlasts its call is good, as the card says it. */
const GOOD_FOR = 'your yes is for the next call that is the same, once, and ends unused when the agent’s next turn ends; only a turn whose end the CLI reports counts';

/** The same, of a yes for an agent. */
const FOR_AGENT = 'your yes is for this agent until the session ends or goes on in the sandbox, and not for one whose definition changes';

const callsOf: SessionLaunch['session'] = ({ cwd, reads, permit, told: heard, leaves, fullAuto }) => {
  const reading = weighSession(cwd), clear = clearSession(cwd), lasting = permit === undefined || reads.cardOutlasts !== true ? null : lastingCards(permit);
  /** What cannot be read is the CLI's to decide. */
  const weigh = async (call: OwnCall): ReturnType<typeof reading> => { const read = await tryCatch(() => reading(call)); return read.ok ? read.value : null; };
  onAbort(leaves, () => { lasting?.close(); });
  let asked: Asked | null = null;
  type Found = { readonly call: OwnCall; readonly why: string; readonly push: Named | null };
  /** What a call does. The next command ends the yes to the one before it, but not to the one it is a part of. */
  const begun = (made: SessionCall): readonly OwnCall[] => {
    const calls = callsAt(reads, made), parent = made.parent ?? '', isPart = parent !== '' && parent === asked?.id;
    if (!isPart && calls.some(({ kind }) => kind === 'shell')) asked = null;
    return calls;
  };
  /** Why Briefy asks about a call, with the push it names. */
  const whyOf = async (call: OwnCall): Promise<Found | null> => {
    const weighed = await weigh(call);
    if (weighed === null) return null;
    const push = call.kind === 'shell' ? await within(pushNamed(call.command, call.from ?? cwd), NAMING_MS) : null;
    return { call, push, why: push === null ? weighed.why : `${weighed.why}, to ${shownAddress(push.to) ?? NOT_SHOWN}${forcedSaid(push)}` };
  };
  /** The question whether work may go to an agent that Briefy does not see. A yes is for that agent, as it is defined now, or
   *  for one call where the work is of one call alone. */
  const handedOver = async ({ agent, by, why, once }: HandOver, { tool, input }: SessionCall, signal: AbortSignal | undefined): Promise<CallSaid> => {
    const asks = { ...personal(describePermission(tool, fields(input), cwd)), what: once === true ? `${why} · ${GOOD_FOR}` : `${why}. May this work go to ${agent}? · ${FOR_AGENT}`, reversible: false, lasts: undefined, exact: digestOf(agent, by) };
    const said = await lasting?.ask(JSON.stringify([agent.toLowerCase(), by]), asks, signal, once === true ? {} : { keepsYes: true });
    return said === 'allow' ? null : { refused: said === 'deny' ? `not run: the user said no to it. ${why}.` : refusedAs(said) };
  };
  type Reason = Pick<Found, 'call' | 'why'>;
  const since = Date.now(), deleted = new Map<string, ReadonlySet<string>>();
  /** The files whose deletion is the whole reason a call is asked about, by the names its card shows; null for any other reason. */
  const deletes = async ({ call, why }: Reason): Promise<readonly string[] | null> => {
    if (call.kind !== 'shell') return null;
    const read = await tryCatch(async () => takesYours(call.from ?? cwd, call.command, { temp: null, since, project: await projectAt(cwd, call.from) })), taken = read.ok ? read.value : null;
    return taken === null || taken.unsure || takenSaid(taken) !== why ? null : taken.names;
  };
  /** Whether the user allowed all of this on the card of the command it is a part of. */
  const covered = async (found: readonly Reason[], parent: string): Promise<boolean> => {
    const shown = deleted.get(parent), names = shown === undefined ? [] : await Promise.all(found.map(deletes));
    return names.length > 0 && names.every((each) => each?.every((name) => shown?.has(name) === true) === true);
  };
  /** What is said of a call that Briefy does not ask about: a yes on full-auto, where Briefy could read all the call does. */
  const passes = async ({ tool, input }: SessionCall, calls: readonly OwnCall[]): Promise<CallSaid> => {
    if (reads.takesYes !== true || fullAuto?.() !== true || reads.unread?.(tool, input) === true) return null;
    const read = await tryCatch(() => Promise.all(calls.map(clear)));
    return read.ok && read.value.every(Boolean) ? ALLOWED : null;
  };
  type By = Pick<SessionCall, 'id' | 'log'>;
  const keep = (found: readonly Found[], by: By, { onCard }: Pick<Asked, 'onCard'>): void => {
    for (const { call, push } of found) if (push !== null && call.kind === 'shell') asked = { id: by.id, log: by.log, command: call.command, push, onCard, allowed: onCard };
  };
  /** The question on one card of Briefy's, which the call waits for. The card says each thing the call does that is asked about. */
  const onCard = async (found: readonly [Found, ...Found[]], by: By, signal: AbortSignal | undefined): Promise<CallSaid> => {
    const cardFor = ({ call, why, push }: Found): { readonly req: PermissionRequest; readonly exact: string } => {
      const req = cardOf(call, cwd), command = commandIn(req);
      return { req: personal(command === null ? req : unsigned(req, command), why), exact: digestOf(command ?? JSON.stringify(req.input), push?.to ?? null) };
    };
    const [first, ...more] = found, one = cardFor(first), each = [one, ...more.map(cardFor)];
    const all = (key: 'what' | 'blastRadius'): string => [...new Set(each.map(({ req }) => req[key]))].join(' · ');
    // One plain line stands for them all only where each card's says the same.
    const { plain, ...joined } = one.req, plains = new Set(each.map(({ req }) => req.plain));
    const put = { ...joined, ...(plains.size === 1 && plain !== undefined ? { plain } : {}), what: all('what'), blastRadius: all('blastRadius'), reversible: each.every(({ req }) => req.reversible), lasts: undefined, exact: each.map(({ exact }) => exact).join(' ') };
    // Read before the answer, while the files are there.
    const names = (await Promise.all(found.map(deletes))).flatMap((each) => each ?? []);
    // The answer is for a call that is the same in all its card shows, and for a push of the same commits.
    const same = JSON.stringify([put.what, put.blastRadius, put.exact, found.map(({ call, push }) => [call, push])]);
    const said = lasting === null ? await permit?.(put, signal ?? new AbortController().signal, { here: true }) : await lasting.ask(same, { ...put, what: `${put.what} · ${GOOD_FOR}` }, signal);
    if (said !== 'allow') return { refused: refusedAs(said) };
    keep(found, by, { onCard: true });
    if (by.id !== '') deleted.set(by.id, new Set(names));
    // A CLI that takes a yes would ask a second time without one.
    return reads.takesYes === true ? ALLOWED : null;
  };
  /** Whether a command that was asked about may still run. The CLI's record knows nothing of a yes on Briefy's card. */
  const goesOn = async ({ id, log, onCard }: Asked): Promise<boolean> => onCard || await reads.record?.runs(log, id) === true;
  /** Whether this push is the one a command names that the user allowed, in the CLI's prompt for it (`byUser`: that call) or
   *  on Briefy's card, and that still runs. What a hook, a rule or a mode allowed was not the user's answer. The yes is taken
   *  while it is read, so two pushes at once are never both let go on it, and it ends with the command. */
  const named = async (push: Push, { replaced, byUser }: { readonly replaced: readonly string[]; readonly byUser: string | null }): Promise<boolean> => {
    const given = asked;
    if (given === null) return false;
    asked = null;
    const runs = await goesOn(given), allowed = given.allowed || byUser === given.id;
    if (runs && allowed && await spends(new Map([[given.id, given.push]]), push, replaced)) return true;
    // Once one is asked about for itself while the command runs, a later word of the CLI's changes nothing.
    if (!runs || allowed) asked ??= given;
    return false;
  };
  return {
    asks: async (made) => {
      const calls = begun(made);
      // Its card names the push, once the hook knows to wait for it.
      if (reads.record === undefined) {
        const found = await eachSaid(calls, async (call) => { const said = await weigh(call); return said === null ? null : { call, why: said.why }; });
        if (found.length === 0) return passes(made, calls);
        return await covered(found, made.parent ?? '') ? null : whyAll(found);
      }
      const found = await eachSaid(calls, whyOf);
      if (found.length === 0) return null;
      keep(found, made, { onCard: false });
      return whyAll(found);
    },
    card: async (made, signal) => {
      if (made.handOver !== undefined) return handedOver(made.handOver, made, signal);
      const [first, ...more] = await eachSaid(begun(made), whyOf);
      return first === undefined ? null : onCard([first, ...more], made, signal);
    },
    // Nothing says when the command of a yes on Briefy's card is over, so the yes ends with the turn at the latest.
    told: (news) => {
      if (news.kind === 'exit') lasting?.close();
      if (news.kind === 'ended') lasting?.turnEnded();
      if (news.kind === 'ended' || news.kind === 'asked') {
        if (asked?.onCard === true) asked = null;
        deleted.clear();
      }
      return heard(news);
    },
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
