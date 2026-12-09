// `l` on the login card: hand the terminal to the vendor's own login, and when it returns, reopen the front on
// the same login so your next line is answered by the model you had. The command comes from the daemon's event —
// the client never knows a vendor's name (R18, R25) — and nothing emulates a terminal: the login prompt, the
// browser it opens and the code you paste all happen on the tty the client already owns (§12 phase 3).
import type { Client } from './client.js';
import type { Handed, Program } from './handover.js';
import { FAILED, type Tell } from './live.js';

export type SignIn = { readonly client: Client; readonly say: Tell; readonly io: Handed };

export const signIn = async (d: SignIn, candidate: string, program: Program): Promise<void> => {
  const ran = await d.io.handOver(program);
  if (!ran.ok) {
    d.say(`could not run ${program.command}: ${ran.error}`, '', FAILED);
    return;
  }
  if (ran.value !== 0) {
    d.say(`${program.command} exited ${String(ran.value)} — not signed in; l tries again`, '', FAILED);
    return;
  }
  const back = await d.client.call('front.select', { id: candidate, fresh: true });
  d.say(back.ok ? (typeof back.value === 'string' ? back.value : 'signed in') : back.error, '', back.ok ? {} : FAILED);
};
