// Sign in from any device (sign in on the fly, 2026-10-05): a client with no terminal — the phone, `briefy say` — opens a
// room on a CLI that is not signed in, and the daemon runs the CLI's device grant itself: the link and the one-time code
// go on a card every client draws, the room opens once the login lands, and `cancel` stops it. Fed what Codex 0.160.0
// prints for `login --device-auth`, colours and all; no process is run.
import { describe, expect, it, vi } from 'vitest';
import { err, ok } from '../core/result.js';
import { until } from '../workers/fixture.js';
import { deviceSignIn, type Opens, type Unattended } from './room-device-login.js';

const PRINTED = [
  'Welcome to Codex [v0.160.0]\n',
  '\u001b[1mFollow these steps to sign in with ChatGPT using device code authorization:\u001b[0m\n\n',
  '1. Open this link in your browser and sign in to your account\n   \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\n\n',
  '2. Enter this one-time code \u001b[90m(expires in 15 minutes)\u001b[0m\n   \u001b[94mAAAAB-BB6TU\u001b[0m\n',
];

/** A login that prints `printed`, and ends when the test says — or when it is stopped, interrupted. */
const stand = (printed: readonly string[]) => {
  let end: (code: number | null) => void = () => undefined;
  const ended = new Promise<number | null>((resolve) => {
    end = resolve;
  });
  const stop = vi.fn(() => {
    end(130);
  });
  const run = vi.fn((): Unattended => ({
    said: (hear) => {
      setImmediate(() => {
        for (const text of printed) hear(text);
      });
    },
    ended,
    stop,
  }));
  return { run, stop, end: (code: number) => { end(code); } };
};

// A device grant as Codex 0.160.0 printed one. Codex's own login is no room's way in any more (task row 106: Codex runs on
// Briefy's Sign in with ChatGPT), so the grant is the test's own: what any CLI with one would be run with.
const LOGIN = { command: 'codex', args: ['login', '--device-auth'], code: /one-time code[\s\S]{0,120}?\b([A-Z0-9]{4,6}-[A-Z0-9]{4,6})\b/u };
const WHO = { cli: 'codex', name: 'Codex' };

/** An asker that keeps what it was asked and how each card closed. */
const cards = () => {
  const asked: { readonly text: string; readonly id: string | undefined; readonly answer: (a: string) => void }[] = [];
  const closed: string[] = [];
  const asker = {
    ask: vi.fn((text: string, _options: readonly string[], extra?: { readonly id?: string }) => new Promise<string>((resolve) => { asked.push({ text, id: extra?.id, answer: resolve }); })),
    answer: vi.fn((id: string, answer: string) => { closed.push(`${id}: ${answer}`); asked.find((a) => a.id === id)?.answer(answer); return true; }),
  };
  return { asker, asked, closed };
};

/** Codex's device sign-in, on its card: the login, the cards, what opens, and what the opening said. */
const upOnCard = async (opens: Opens = () => Promise.resolve(ok('9'))) => {
  const p = stand(PRINTED);
  const c = cards();
  const opened = vi.fn(opens);
  const said = await deviceSignIn({ asker: c.asker, run: p.run }, LOGIN, WHO, opened);
  return { p, c, opened, said };
};

describe('a CLI signed in from any device', () => {
  it('puts the link and the one-time code on a card, and opens the room once the login lands', async () => {
    const { p, c, opened, said } = await upOnCard();
    expect(p.run).toHaveBeenCalledWith('codex', ['login', '--device-auth']);
    expect(said).toEqual({ ok: true, value: "Codex isn't signed in on this machine — a card has the link and code to sign it in from any device; the agent opens once you have" });
    expect(c.asked.map((a) => [a.id, a.text])).toEqual([['signin:codex', 'Sign Codex in for every agent: open https://auth.openai.com/codex/device on any device and enter AAAAB-BB6TU — the agent opens once you have']]);
    p.end(0);
    await until(() => opened.mock.calls.length > 0, 1000);
    expect([opened.mock.calls.length, c.closed]).toEqual([1, ['signin:codex: signed in']]);
  });

  it.each<[string, Opens, string]>([
    ['was refused', () => Promise.resolve(err('its version is too old')), 'its version is too old'],
    ['failed', () => Promise.reject(new Error('no space left')), 'no space left'],
  ])('says on a card why the room did not open once the login landed, where it %s', async (_how, opens, why) => {
    const { p, c } = await upOnCard(opens);
    p.end(0);
    await until(() => c.asked.length > 1, 1000);
    expect([c.closed, c.asked.at(-1)?.text]).toEqual([['signin:codex: signed in'], `Codex is signed in, but its agent did not open: ${why}`]);
  });

  it('cancel on the card stops the login, and nothing opens', async () => {
    const { p, c, opened } = await upOnCard();
    c.asked[0]?.answer('cancel');
    await until(() => c.closed.length > 0, 1000);
    expect([p.stop.mock.calls.length, opened.mock.calls.length, c.closed]).toEqual([1, 0, ['signin:codex: not signed in']]);
  });

  it('one sign-in per CLI: a second opening points at the card already up', async () => {
    const p = stand(PRINTED);
    const c = cards();
    await deviceSignIn({ asker: c.asker, run: p.run }, LOGIN, WHO, vi.fn<Opens>());
    expect(await deviceSignIn({ asker: c.asker, run: p.run }, LOGIN, WHO, vi.fn<Opens>())).toEqual({ ok: false, error: "Codex's sign-in card is up already — its link and code are on it" });
    p.end(1);
    await until(() => c.closed.length > 0, 1000);
  });

  it('a login that cannot start here says its own last word, and raises no card', async () => {
    const p = stand(['Error logging in with device code: device code login is not enabled for this Codex server.\n']);
    const c = cards();
    setImmediate(() => {
      setImmediate(() => {
        p.end(1);
      });
    });
    expect(await deviceSignIn({ asker: c.asker, run: p.run }, LOGIN, WHO, vi.fn<Opens>())).toEqual({ ok: false, error: 'Codex could not start its sign-in here: Error logging in with device code: device code login is not enabled for this Codex server.' });
    expect(c.asked).toEqual([]);
  });

  it('a login that prints no code in time is stopped', async () => {
    const p = stand(['starting device code login flow\n']);
    const c = cards();
    expect(await deviceSignIn({ asker: c.asker, run: p.run, readMs: 50 }, LOGIN, WHO, vi.fn<Opens>())).toEqual({ ok: false, error: 'Codex could not start its sign-in here: starting device code login flow' });
    expect(p.stop).toHaveBeenCalled();
  });
});
