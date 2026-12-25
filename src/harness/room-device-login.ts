// **Sign in from any device** (sign in on the fly, 2026-10-05): a client with no terminal to hand a login to — the phone,
// `/drive` typed into `briefy say` — still never strands you. Where the CLI's own login is a device grant (RFC 8628: it
// prints a link and a one-time code, then polls until the sign-in is finished elsewhere), the daemon runs it itself, as
// you and outside the jail like every sign-in, reads the link and the code out of what it prints, and puts them on a
// card — the one surface every client already draws and answers, the phone's included. The login lands in your CLI's
// own home, so every room copies it after; once it does, the room you asked for opens on its own. `cancel` on the card
// stops the login. One sign-in per CLI at a time: a second ask points at the card already up.
import { spawn } from 'node:child_process';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Asker } from './ask.js';

/** A login running with no terminal: what it prints as it prints it, how it ends, and a way to stop it. */
export type Unattended = { readonly said: (hear: (text: string) => void) => void; readonly ended: Promise<number | null>; readonly stop: () => void };

/** The login as a child of the daemon: no stdin — nothing is ever typed into it — and both its streams read. */
const runUnattended = (command: string, args: readonly string[]): Unattended => {
  const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  const hears: ((text: string) => void)[] = [];
  const heard = (chunk: Buffer): void => {
    for (const hear of hears) hear(chunk.toString('utf8'));
  };
  child.stdout.on('data', heard);
  child.stderr.on('data', heard);
  const ended = new Promise<number | null>((resolve) => {
    child.on('error', () => {
      resolve(null);
    });
    child.on('exit', (code) => {
      resolve(code);
    });
  });
  return { said: (hear) => hears.push(hear), ended, stop: () => child.kill('SIGINT') };
};

/** How long a login has to print its link and code before it is taken for one that cannot start here. */
const READ_MS = 30_000;
const LINK = /https:\/\/[^\s"'<>)]+/u;
/** A terminal's colour codes, stripped before anything is read. */
const COLOURS = /\u001b\[[0-9;?]*[A-Za-z]/gu;

/** The link and the code, once the login has printed both; what it printed, where it ended or ran out of time first. */
type Shown = { readonly link: string; readonly code: string };
const shownBy = (p: Unattended, code: RegExp, readMs: number): Promise<Shown | string> =>
  new Promise((resolve) => {
    let text = '';
    const timer = setTimeout(() => { resolve(text); }, readMs);
    timer.unref();
    p.said((chunk) => {
      text += chunk.replace(COLOURS, '');
      const address = LINK.exec(text)?.[0], shown = code.exec(text)?.[1];
      if (address === undefined || shown === undefined) return;
      clearTimeout(timer);
      const found: Shown = { link: address, code: shown };
      resolve(found);
    });
    void p.ended.then(() => {
      clearTimeout(timer);
      resolve(text);
    });
  });

/** The last line a login printed: its own word on why it could not start (an account with device codes turned off). */
const lastLine = (text: string): string => text.trim().split('\n').at(-1)?.trim() ?? '';

/** The CLIs whose device sign-in runs now. */
const running = new Set<string>();

export type DeviceLogin = { readonly command: string; readonly args: readonly string[]; readonly code: RegExp };
export type Opens = () => Promise<Result<string, string>>;
export type DeviceDeps = { readonly asker: Pick<Asker, 'ask' | 'answer'>; readonly run?: (command: string, args: readonly string[]) => Unattended; readonly readMs?: number };

/** The device sign-in, on a card: its answer is what the opening says — an error, for nothing opened yet — and `then`
 *  opens the room once the login has landed. Whoever asked was answered long before that, so why it did not open is a card too. */
export const deviceSignIn = async (o: DeviceDeps, login: DeviceLogin, who: { readonly cli: string; readonly name: string }, then: Opens): Promise<Result<string, string>> => {
  if (running.has(who.cli)) return err(`${who.name}'s sign-in card is up already — its link and code are on it`);
  running.add(who.cli);
  const p = (o.run ?? runUnattended)(login.command, login.args);
  const shown = await shownBy(p, login.code, o.readMs ?? READ_MS);
  if (typeof shown === 'string') {
    running.delete(who.cli);
    p.stop();
    return err([`${who.name} could not start its sign-in here`, lastLine(shown)].filter((said) => said !== '').join(': '));
  }
  const id = `signin:${who.cli}`;
  void o.asker.ask(`Sign ${who.name} in for every agent: open ${shown.link} on any device and enter ${shown.code} — the agent opens once you have`, ['cancel'], { id, kind: 'question', outcomes: { cancel: 'sign-in cancelled — nothing opened' } }).then((answer) => {
    if (answer === 'cancel') p.stop();
  });
  void p.ended.then(async (code) => {
    running.delete(who.cli);
    o.asker.answer(id, code === 0 ? 'signed in' : 'not signed in');
    const opened = code === 0 ? await tryCatch(then) : null, failed = opened === null ? null : opened.ok ? opened.value : err(opened.error.message);
    if (failed?.ok === false) await o.asker.ask(`${who.name} is signed in, but its agent did not open: ${failed.error}`, ['close'], { kind: 'question' });
  });
  return ok(`${who.name} isn't signed in on this machine — a card has the link and code to sign it in from any device; the agent opens once you have`);
};

/** Ok is a card up — nothing opened yet — which an opening says as its refusal: a client that knows no sign-in reads it. */
export const asRefusal = (r: Result<string, string>): Result<string, string> => (r.ok ? err(r.value) : r);
