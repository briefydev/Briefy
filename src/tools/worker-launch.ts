// **What a worker with no sandbox is started with** (`workers/sandbox-for.ts`): a push on which git runs its pre-push hook
// from this launch, a script's or an alias's too, goes to the permission gate as the `git push` it amounts to. So the dial
// decides it as it decides one the worker names: a card, or parked on full-auto.
import { plainAsYou, plainPush } from '../workers/plain-card.js';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { plainlyLooks } from '../harness/modes.js';
import { NOT_SHOWN, shownAddress, signInsBack, signInsHidden } from '../core/git-address.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { quoted } from '../core/shell.js';
import type { OwnCall } from '../providers/types.js';
import { denialOf, SHOWN_AS_COMMAND, type Decision, type PermissionRequest, type SpawnOptions } from '../workers/adapter.js';
import { describePermission, isUnjailed, UNJAILED } from '../workers/describe.js';
import { workerEnv } from '../workers/env.js';
import { onDiskSoFar } from '../workers/jail-paths.js';
import type { OpenLaunch } from '../workers/sandbox-for.js';
import { terminalEnv } from '../workers/terminal-env.js';
import { AT_ONCE, lineLimit } from './hard-limit.js';
import { forcedSaid, mayLast, pushNamed, sendsWork, spends, type Named } from './named-push.js';
import { pushed, startedAsking } from './own-launch.js';
import { projectAt } from './call-place.js';
import { decidedAt, ownTool, secretRead } from './own.js';
import { othersKept, pushSaid, workersWay, type Push } from './push-ask.js';

/** How git names the local side of a ref it deletes (`githooks(5)`, pre-push). */
const DELETED = '(delete)';
/** The push as one command, to the address git reports, each ref by its whole name and marked where it replaces commits. */
const lineOf = ({ url, refs }: Push, replaced: readonly string[]): string => {
  const specs = refs.map((ref) => { const [from = '', , to = ''] = ref.split(' '); return `${replaced.includes(to) ? '+' : ''}${from === DELETED ? '' : from}:${to}`; });
  return ['git push', ...[url ?? NOT_SHOWN, ...specs].map(quoted)].join(' ');
};
/** `run`: what a run apart is told from every other by, or null; an answer kept for its push is then used by none of theirs. */
export const requestOf = (push: Push, { replaced, run }: { readonly replaced: readonly string[]; readonly run: string | null }): PermissionRequest =>
  ({ ...describePermission('Bash', { command: lineOf(push, replaced) }, push.at), what: `a command it ran pushes: ${pushSaid(push, replaced)}`, exact: digestOf(push.to, run), plain: plainPush(push.remote ?? push.url, refsDo(push)) });
/** What a push's refs do on the remote, as git hands them: send commits, or delete a branch. */
const refsDo = ({ refs }: Push): { readonly sends: number; readonly deletes: number } => {
  const deletes = refs.filter((ref) => ref.split(' ')[0] === DELETED).length;
  return { sends: refs.length - deletes, deletes };
};

const allowed = (d: Decision): boolean => d === 'allow' || d === 'always' || d === 'session' || d === 'project';
/** Why a push git has started does not go, or null where it does. */
export const refusalOf = (d: Decision): string | null => (allowed(d) ? null : `not pushed: ${denialOf(d) ?? 'a push git has started cannot be edited'}`);
export const commandIn = ({ input }: PermissionRequest): string | null => (isObject(input) && typeof input['command'] === 'string' ? input['command'] : null);
const hidesIn = (command: string): 'all' | 'sign-in' => (sendsWork(command) ? 'all' : 'sign-in');
/** A command as the gate reads it: no address in it carries a sign-in, so none is shown or logged, nor a query where it
 *  sends work elsewhere. */
export const unsigned = (req: PermissionRequest, command: string): PermissionRequest => {
  const hides = hidesIn(command);
  return { ...req, input: { ...(isObject(req.input) ? req.input : {}), command: signInsHidden(command, hides) }, what: signInsHidden(req.what, hides) };
};
/** An edit of a command runs with its addresses as the command had them, where the person left them as they were shown. */
const editBack = (d: Decision, command: string): Decision => {
  if (typeof d !== 'object' || !('edit' in d) || !isObject(d.edit) || typeof d.edit['command'] !== 'string') return d;
  return { edit: { ...d.edit, command: signInsBack(d.edit['command'], command, hidesIn(command)) } };
};
/** A call's digest, by a key of this daemon's life alone: a request may be logged, and what it digests may hold a sign-in. */
const KEY_BYTES = 32, KEY = randomBytes(KEY_BYTES);
export const digestOf = (...parts: readonly (string | null)[]): string => createHmac('sha256', KEY).update(JSON.stringify(parts)).digest('hex');
/** A command as its card says it: with where its push goes, if it names one. No yes to a command that sends work, or that
 *  sets git's hooks for its own run, lasts past that call. */
const addressed = (req: PermissionRequest, command: string, push: Named | null): PermissionRequest => {
  const asked = mayLast(command) ? req : { ...req, lasts: undefined };
  return push === null ? asked : { ...asked, what: `${req.what}, to ${shownAddress(push.to) ?? NOT_SHOWN}${forcedSaid(push)}` };
};

/** A read of a file as the gate reads one: the command it amounts to. */
export const readAs = (path: string, cwd: string): PermissionRequest =>
  ({ ...describePermission('Bash', { command: `cat ${quoted(resolve(cwd, path))}` }, cwd), ...readPlain(path, cwd) });
/** A read is said as one, with the place of the file it reads. */
const readPlain = (path: string, cwd: string): Pick<PermissionRequest, 'plain'> => { const { plain } = describePermission('Read', { file_path: resolve(cwd, path) }, cwd); return plain === undefined ? {} : { plain }; };
/** The secret a file tool's read opens, by its name or by where a link leads, as the command it amounts to; else null. */
const secretIn = ({ tool, input }: PermissionRequest, cwd: string): PermissionRequest | null => {
  if (tool !== 'Read' || !isObject(input) || typeof input['file_path'] !== 'string') return null;
  const named = resolve(cwd, input['file_path']), held = [named, onDiskSoFar(named)].find((path) => secretRead(cwd, { kind: 'read', path }));
  return held === undefined ? null : readAs(held, cwd);
};
/** Any call but a command, asked as it is, or as the read it amounts to where it reads a secret. */
const askedAsRead = (onPermission: SpawnOptions['onPermission'], cwd: string): SpawnOptions['onPermission'] => async (req, signal) => {
  const read = isUnjailed(req) ? null : secretIn(req, cwd);
  if (read === null) return onPermission(req, signal);
  const said = await onPermission({ ...read, what: req.what }, signal);
  return typeof said === 'object' && 'edit' in said ? { refused: SHOWN_AS_COMMAND } : said;
};

/** The call of a command whose request names none: the next such command ends the one before it. */
const ONE_AT_A_TIME = '';

/** What a CLI whose own check decides asks for: the person's to answer on every dial, with why Briefy asks where it does. */
export const personal = (req: PermissionRequest, why = ''): PermissionRequest => ({ ...req, blastRadius: `${UNJAILED}: ${req.blastRadius}`, what: why === '' ? req.what : `${req.what}: ${why}`, ...plainAsYou(req) });
type Now = Pick<PermissionRequest, 'cliDecidesNow'>;
type Weighed = { readonly why: string; readonly secret: boolean };

type Weighs = { readonly weigh: (call: OwnCall, now: Now) => Promise<Weighed | null>; readonly lineOver: (command: string, now: Now, from?: string) => Promise<string | null> };
/** How much of a command is read, by whether the CLI's own check decides this call. */
type Reading = (now: Now) => Pick<Parameters<typeof lineLimit>[2], 'asYou' | 'own'>;
/** What is read of a command and of a read; an edit and any other call are none of it. */
const weighLines = (cwd: string, reading: Reading): Weighs => {
  const since = Date.now(), lineOver: Weighs['lineOver'] = async (command, now, from) => lineLimit(command, { cwd: from ?? cwd }, { temp: null, since, project: await projectAt(cwd, from), ...reading(now) });
  return { lineOver, weigh: async (call, now) => {
    if (call.kind === 'read') return secretRead(call.from === cwd ? cwd : (await decidedAt({ cwd }, call)).cwd, call, reading(now).own) ? { why: 'it reads a secret', secret: true } : null;
    if (call.kind !== 'shell') return null;
    const why = await lineOver(call.command, now, call.from);
    return why === null ? null : { why, secret: why in AT_ONCE };
  } };
};
/** Why Briefy asks about a call whatever the CLI's own check makes of it, or null: what it asks the chat's user about
 *  (`own-launch.ts`). `lineOver`: the same of a command. */
const weighIn = (cwd: string, reading: Reading): Weighs => {
  const { lineOver, weigh } = weighLines(cwd, reading);
  return { lineOver, weigh: async (call, now) => {
    if (call.kind !== 'edit') return weigh(call, now);
    const { tool, input } = await ownTool(call, cwd);
    return (await tool.permissionOf(input, { cwd })) === 'outward' ? { why: 'it changes a file Briefy asks about first', secret: false } : null;
  } };
};
/** The same in a session with no sandbox: a publish, a secret and a deletion of the user's files. A reading that fails rejects, and says nothing of the call. */
export const weighSession = (cwd: string): (call: OwnCall) => Promise<Weighed | null> => {
  const { weigh } = weighLines(cwd, () => ({ asYou: true, own: 'open' }));
  return (call) => (call.kind === 'other' && call.unread === true ? Promise.resolve({ why: `Briefy cannot tell what ${call.name} does here`, secret: false }) : weigh(call, {}));
};

/** Whether nothing Briefy asks a worker about is in this call of a session, where no other check would read it: all of it is
 *  read, as of a worker's whose CLI has none. */
export const clearSession = (cwd: string): (call: OwnCall) => Promise<boolean> => {
  const { weigh } = weighIn(cwd, () => ({ asYou: false, own: 'open' }));
  return async (call) => (await weigh(call, {})) === null;
};

export const workerLaunch: OpenLaunch = {
  way: (git, shells) => workersWay(git, shells),
  others: (folder, way, terminal) => othersKept({ env: terminal === undefined ? workerEnv() : terminalEnv(terminal), folder, way }),
  launch: (cwd, onPermission, run) => {
    /** The push each command in hand was allowed to make, by the command's call: asked once, on that command's own card. It is
     *  known by its folder, its remote and address, and the names of its refs, never by the commits they hold. */
    const named = new Map<string, Named>();
    const way = run?.hooksFolder === true ? 'folder' : 'config';
    // Without the CLI's own check Briefy's reading of a call is the one there is, and reads it whole.
    const { weigh, lineOver } = weighIn(cwd, ({ cliDecidesNow }) => ({ asYou: run?.cliDecides === true && cliDecidesNow === true }));
    return {
      onPermission: async (req, signal) => {
        const command = commandIn(req), id = req.callId ?? ONE_AT_A_TIME;
        if (command === null) return askedAsRead(onPermission, cwd)(req, signal);
        named.delete(id);
        const push = await pushNamed(command, cwd), exact = digestOf(command, push?.to ?? null);
        const decision = await onPermission({ ...addressed(unsigned(req, command), command, push), exact }, signal);
        if (allowed(decision) && push !== null) named.set(id, push);
        return editBack(decision, command);
      },
      asYou: {
        ...(way === 'folder' ? { hooksFolder: true } : {}),
        first: async (_id, call, drifted, made) => (await weigh(call, drifted ? {} : { cliDecidesNow: true })) !== null
          || (drifted && call.kind !== 'read' && !(call.kind === 'shell' && plainlyLooks(describePermission('Bash', { command: made ?? call.command }, cwd)))),
        asked: async (call, req) => {
          const read = await tryCatch(() => weigh(call, req)), weighed = read.ok ? read.value : null;
          // What Briefy asks about, or could not weigh, is answered once each time.
          const put = read.ok && weighed === null ? req : { ...req, lasts: undefined };
          if (weighed?.secret !== true) return personal(put, weighed?.why);
          if (call.kind !== 'read') return put;
          const line = readAs(call.path, cwd);
          return await lineOver(commandIn(line) ?? '', req) === null ? personal(put, weighed.why) : { ...line, what: req.what };
        },
        ended: (callId) => { if (callId === undefined) named.clear(); else named.delete(callId); },
        start: (over, { asking, person } = {}) => {
          const run = asking?.apart === true ? randomUUID() : null;
          const decide = pushed({
            named: async (push, replaced) => run === null && spends(named, push, replaced),
            ask: async (push, replaced, signal) => {
              const req = requestOf(push, { replaced, run }), ended = new AbortController(), refusal = Promise.withResolvers<Decision>();
              const answer = onPermission(person === true ? personal(req) : req, signal === undefined ? ended.signal : AbortSignal.any([signal, ended.signal]));
              asking?.waits(answer, (why) => { refusal.resolve({ refused: `${why} — ${pushSaid(push, replaced)}` }); ended.abort(); });
              const decision = await Promise.race([answer, refusal.promise]);
              return refusalOf(decision);
            },
          });
          return startedAsking(async (push, signal) => {
            const why = await decide(push, signal);
            if (why !== null) asking?.refused?.();
            return why;
          }, { env: over, folder: cwd, way });
        },
      },
    };
  },
};
