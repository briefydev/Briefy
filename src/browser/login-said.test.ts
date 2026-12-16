// `/login <site>`: the password is asked for on a secret card, and its words are in nothing that is said or sent on.
import { describe, expect, it } from 'vitest';
import { recording } from '../harness/fixture.js';
import { openedAt } from '../workers/fixture.js';
import { loginSaid, type LoginDeps } from './login-said.js';

const PASSWORD = 'hunter2 — a secret';

describe('a site’s login given through /login', () => {
  it('asks the password on a secret card, keeps it, and says it nowhere', async () => {
    const store = await openedAt('login.sqlite'), { bus, seen } = recording();
    const cards: { readonly text: string; readonly secret: boolean }[] = [];
    const ask: LoginDeps['ask'] = (text, _options, extra) => {
      cards.push({ text, secret: extra?.secret === true });
      return Promise.resolve(cards.length === 1 ? 'ada' : PASSWORD);
    };
    const said = await loginSaid(['app.example'], { store, bus, ask, now: () => 1 });
    expect(cards.map((c) => c.secret)).toEqual([false, true]);
    expect(store.loginOf('https://app.example')).toEqual({ username: 'ada', password: PASSWORD });
    expect(seen.map((e) => e.type)).toEqual(['login.kept']);
    expect(JSON.stringify([said, seen, cards, await loginSaid([], { store, bus, ask, now: () => 1 })])).not.toContain(PASSWORD);
    store.close();
  });
});
