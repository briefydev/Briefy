// **What a worker with no sandbox is started with** (`workers/sandbox-for.ts`): a push on which git runs its pre-push hook
// from this launch, a script's or an alias's too, goes to the permission gate as the `git push` it amounts to. So the dial
// decides it as it decides one the worker names: a card, or parked on full-auto.
import { createHmac, randomBytes } from 'node:crypto';
import { NOT_SHOWN, shownAddress, signInsBack, signInsHidden } from '../core/git-address.js';
import { isObject } from '../core/schema.js';
import { quoted } from '../core/shell.js';
import { denialOf, type Decision, type PermissionRequest } from '../workers/adapter.js';
import { describePermission } from '../workers/describe.js';
import { workerEnv } from '../workers/env.js';
import type { OpenLaunch } from '../workers/sandbox-for.js';
import { forcedSaid, pushNamed, sendsWork, spends, type Named } from './named-push.js';
import { pushed, startedAsking } from './own-launch.js';
import { othersKept, pushSaid, workersUnasked, type Push } from './push-ask.js';

/** How git names the local side of a ref it deletes (`githooks(5)`, pre-push). */
const DELETED = '(delete)';
/** The push as one command, to the address git reports, each ref by its whole name and marked where it replaces commits. */
const lineOf = ({ url, refs }: Push, replaced: readonly string[]): string => {
  const specs = refs.map((ref) => { const [from = '', , to = ''] = ref.split(' '); return `${replaced.includes(to) ? '+' : ''}${from === DELETED ? '' : from}:${to}`; });
  return ['git push', ...[url ?? NOT_SHOWN, ...specs].map(quoted)].join(' ');
};
const requestOf = (push: Push, replaced: readonly string[]): PermissionRequest =>
  ({ ...describePermission('Bash', { command: lineOf(push, replaced) }, push.at), what: `a command it ran pushes: ${pushSaid(push, replaced)}`, exact: digestOf(push.to) });

const allowed = (d: Decision): boolean => d === 'allow' || d === 'always';
const commandIn = ({ input }: PermissionRequest): string | null => (isObject(input) && typeof input['command'] === 'string' ? input['command'] : null);
const hidesIn = (command: string): 'all' | 'sign-in' => (sendsWork(command) ? 'all' : 'sign-in');
/** A command as the gate reads it: no address in it carries a sign-in, so none is shown or logged, nor a query where it
 *  sends work elsewhere. */
const unsigned = (req: PermissionRequest, command: string): PermissionRequest => {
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
const digestOf = (...parts: readonly (string | null)[]): string => createHmac('sha256', KEY).update(JSON.stringify(parts)).digest('hex');
/** A command as its card says it: with where its push goes, if it names one. */
const addressed = (req: PermissionRequest, push: Named | null): PermissionRequest =>
  (push === null ? req : { ...req, what: `${req.what}, to ${shownAddress(push.to) ?? NOT_SHOWN}${forcedSaid(push)}` });

/** The call of a command whose request names none: the next such command ends the one before it. */
const ONE_AT_A_TIME = '';

export const workerLaunch: OpenLaunch = {
  unasked: (git, shells) => workersUnasked(git, shells),
  others: (folder) => othersKept({ env: workerEnv(), folder }),
  launch: (cwd, onPermission) => {
    /** The push each command in hand was allowed to make, by the command's call: asked once, on that command's own card. It is
     *  known by its folder, its remote and address, and the names of its refs, never by the commits they hold. */
    const named = new Map<string, Named>();
    return {
      onPermission: async (req, signal) => {
        const command = commandIn(req), id = req.callId ?? ONE_AT_A_TIME;
        if (command === null) return onPermission(req, signal);
        named.delete(id);
        const push = await pushNamed(command, cwd), exact = digestOf(command, push?.to ?? null);
        const decision = await onPermission({ ...addressed(unsigned(req, command), push), exact }, signal);
        if (allowed(decision) && push !== null) named.set(id, push);
        return editBack(decision, command);
      },
      asYou: {
        ended: (callId) => { named.delete(callId); },
        start: (asking) => startedAsking(pushed({
          named: (push, replaced) => spends(named, push, replaced),
          ask: async (push, replaced, signal) => {
            const answer = onPermission(requestOf(push, replaced), signal);
            asking?.(answer);
            const decision = await answer;
            return allowed(decision) ? null : `not pushed: ${denialOf(decision) ?? 'a push git has started cannot be edited'}`;
          },
        }), { folder: cwd, way: 'config' }),
      },
    };
  },
};
