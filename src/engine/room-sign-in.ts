// **Sign in on the fly** (the owner, 2026-10-05: "a CLI that isn't signed in must never strand the user in a room").
// Signing in is the first step of opening: a CLI that is not signed in its vendor's own way runs that sign-in first — as
// you, outside the jail, on the terminal this client owns (`ui/handover.ts`, the login card's own way in, `ui/sign-in.ts`)
// — and then the room opens. Where nothing on screen said why before it takes your browser — `/drive`, or a form's Enter
// after a sign-in you left — one card asks first, yes or not now (`signInAsked`, the first-time walk 2026-11-28). The first CLI's lands in your own CLI, which every room reads after;
// Codex's is Briefy's own Sign in with ChatGPT, consented once (task row 106). No login is ever copied into a room.
//
// The same login, run for a room whose CLI shows its login screen anyway — lapsed while you were away — is the bar's
// one interruption (`ui/status.ts`): `ctrl+q l` signs in, and the room opens again on its session, on that login.
import { roomClisResult, type RoomWaits } from '../core/rpc.js';
import { err, ok, type Result } from '../core/result.js';
import type { Handed, Program } from '../ui/handover.js';
import { KEY } from '../ui/keys.js';
import { whySigning } from '../ui/new-form.js';
import { lastWorkerOf } from '../ui/tree.js';
import type { Session } from './session.js';
import { FAILED, type Tell } from '../ui/live.js';
import { askHere } from './local-card.js';

/** The terminal handed to a login, and whether the sign-in's browser callback cannot reach the machine it runs on. */
export type LoginDeps = { readonly io: Handed; readonly headless: boolean };

type Login = NonNullable<RoomWaits['signIn']>;

/** Over SSH, or with the daemon on another machine (`briefy --host`), no browser there can take the sign-in's callback:
 *  the CLI's headless login — a code typed on another device — where it has one. */
export const headlessHere = (env: Readonly<Record<string, string | undefined>>, o: { readonly remote: boolean }): boolean => o.remote || (env['SSH_CONNECTION'] ?? env['SSH_TTY'] ?? '') !== '';

/** The login as this machine can take it, and the line your terminal shows over it: why, and how to leave it. */
const programOf = (login: Login, d: LoginDeps, name: string): Program => ({ command: login.command, args: d.headless && login.headless !== undefined ? login.headless : login.args, says: `briefy: ${whySigning(name, login.plan)} · ^C cancels, and nothing opens` });

/** How a shell reports a program its interrupt ended: 128 and SIGINT's 2 — the ^C, or the Esc a login's own screen
 *  takes for one, that you left the login with. Briefy does not read keys while the login has the terminal (`handover`
 *  gives it the tty whole), so the login's own way out is the way back to the form. */
const INTERRUPTED = 130;

/** The CLI's own login on the terminal until it exits: ok where it signed in, else why not — nothing is opened then. A
 *  login you left is said as yours to leave, never as a failure. */
export const runLogin = async (d: LoginDeps, login: Login, name: string): Promise<Result<true, string>> => {
  const program = programOf(login, d, name);
  const ran = await d.io.handOver(program);
  if (!ran.ok) return err(`could not run ${program.command}: ${ran.error}`);
  if (ran.value === INTERRUPTED) return err('sign-in cancelled');
  return ran.value === 0 ? ok(true) : err(`${program.command} exited ${String(ran.value)} — not signed in`);
};

/** The card a sign-in is asked on (`local-card.ts`), and what each answer does. */
const SIGN_IN_CARD = '@briefy/sign-in';

/** **Asked first, once, in the cockpit** (the first-time walk, 2026-11-28): `/drive codex` left the cockpit for a browser
 *  sign-in the moment the daemon said one was missing. What it is and why, then yes or not now; true on yes. */
export const signInAsked = (s: Session, waits: RoomWaits, d: LoginDeps): Promise<boolean> => {
  const coded = d.headless && waits.signIn?.headless !== undefined;
  const ask = coded ? 'Sign in now, with a code you type on another device?' : 'Open your browser to sign in now?';
  return new Promise((resolve) => {
    askHere(s, { questionId: SIGN_IN_CARD, text: `${whySigning(waits.name, waits.signIn?.plan)}.\n${ask}`, options: ['y', 'n'], consequences: { y: coded ? 'shows a code to type elsewhere' : 'opens your browser', n: 'nothing opens' }, outcomes: { y: 'signing in', n: 'not now' } }, (answer) => { resolve(answer === 'y'); });
  });
};

/** The daemon's offer for a CLI — its name and its own login — as `room.clis` answers it now; none where it has none. */
const offerFor = async (s: Session, adapter: string): Promise<{ readonly name: string; readonly signIn?: Login } | undefined> => {
  const r = await s.props.client.call('room.clis');
  const offers = roomClisResult.safeParse(r.ok ? r.value : null);
  const offer = offers.success ? offers.data.find((o) => o.id === adapter) : undefined;
  return offer === undefined ? undefined : { name: offer.name ?? adapter, ...(offer.signIn === undefined ? {} : { signIn: offer.signIn }) };
};

/** `ctrl+q l` over a room whose CLI shows its login screen: its CLI's own login — the daemon names it, the client never
 *  knows a vendor's (R18) — then the room again on its session, its home given the new login, and the keys back on it. */
export const signInRoom = async (s: Session, d: LoginDeps & { readonly say: Tell }, taskId: string): Promise<void> => {
  const offer = await offerFor(s, lastWorkerOf(s.state().tree, taskId)?.adapter ?? '');
  if (offer?.signIn === undefined) {
    d.say(`#${taskId}'s CLI has no sign-in Briefy can run — sign in with it once in your own terminal`, '', FAILED);
    return;
  }
  d.say(whySigning(offer.name, offer.signIn.plan));
  const signed = await runLogin(d, offer.signIn, offer.name);
  if (!signed.ok) {
    d.say(`${signed.error} · ${KEY.detach} l tries again`, '', FAILED);
    return;
  }
  const back = await s.props.client.call('room.signed', { taskId });
  s.patch({ prompting: false });
  d.say(back.ok ? `signed in — #${taskId} opens again on it, and every agent after` : back.error, '', back.ok ? {} : FAILED);
};

/** The CLI Briefy's own ChatGPT sign-in rides with (task row 106): the daemon names its program on that CLI's offer. */
const ON_PLAN = 'codex';

/** **`/chatgpt sign in`, and the settings' ChatGPT row** (task row 107): Briefy's own Sign in with ChatGPT on this terminal,
 *  the way a room's sign-in runs — never a second terminal. Codex runs on it at once everywhere: the daemon reads the plan
 *  where it is used (task row 109), so its agents, the chat's rows and the workers all take it with no restart. */
export const signInChatgpt = async (s: Session, d: LoginDeps & { readonly say: Tell }): Promise<void> => {
  const offer = await offerFor(s, ON_PLAN);
  if (offer?.signIn === undefined) {
    d.say('no ChatGPT sign-in can run here — `briefy login chatgpt` in a terminal', '', FAILED);
    return;
  }
  const signed = await runLogin(d, offer.signIn, offer.name);
  d.say(signed.ok ? 'signed in to your ChatGPT plan — Codex runs on it now: its agents, and its rows in /model for the chat and your tasks' : signed.error, '', signed.ok ? {} : FAILED);
};
