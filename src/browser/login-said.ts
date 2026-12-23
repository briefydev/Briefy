// `/login <site>` and `/login forget <site>` (T43): a site's login kept sealed in the store, asked for on two
// cards in the chat — the username on one, the password on a secret card whose words are echoed as dots and
// reach the bus masked (`harness/ask.ts`) — so the front is the only channel it ever travels, and the planner
// never sees it: a goal on that site fills the two fields off the store (`execute.ts`). `/login` alone lists
// the sites with one kept, never a value. Each write says itself on the bus (R29): `login.kept`,
// `login.forgotten` — the origin alone.
import type { EventBus } from '../core/events.js';
import type { SecretStore } from '../memory/store-secrets.js';
import { readable } from './read.js';

export type LoginDeps = {
  readonly store: SecretStore;
  readonly bus: EventBus;
  /** The card: `secret` for the password, so what is typed is echoed as dots and reaches nothing in clear. */
  readonly ask: (text: string, options: readonly string[], extra?: { readonly kind: 'question'; readonly secret?: true }) => Promise<string>;
  readonly now: () => number;
};

const FORGET = 'forget';
const USAGE = 'login: /login <site> asks the username and the password for it, once — kept sealed, filled in by Briefy, never shown to a model; /login forget <site> drops it; /login alone lists the sites. Your CLI’s own sign-in is changed in your CLI, in a terminal of its own';

/** The site's origin, from a URL or a bare host. */
const originOf = (site: string): string | null => {
  const url = readable(site);
  return url.ok ? new URL(url.value).origin : null;
};

const listed = (store: SecretStore): string => {
  const origins = store.loginOrigins();
  return origins.length === 0 ? `login: no site has a login kept — ${USAGE}` : `login: kept for ${origins.join(' · ')} — /login forget <site> drops one`;
};

const forgotten = (d: LoginDeps, site: string): string => {
  const origin = originOf(site);
  if (origin === null) return `login: not a site: ${site}`;
  const dropped = d.store.forgetLogin(origin);
  if (!dropped.ok) return `login: ${dropped.error.message}`;
  if (dropped.value) d.bus.emit({ type: 'login.forgotten', origin });
  return dropped.value ? `login: forgotten for ${origin}` : `login: nothing was kept for ${origin}`;
};

/** The two cards, then the row: a blank answer on either keeps nothing. */
const kept = async (d: LoginDeps, origin: string): Promise<string> => {
  const username = (await d.ask(`username for ${origin}`, [], { kind: 'question' })).trim();
  if (username === '') return `login: nothing kept for ${origin} — no username`;
  const password = await d.ask(`Password for ${origin}\nNever shown to a model`, [], { kind: 'question', secret: true });
  if (password === '') return `login: nothing kept for ${origin} — no password`;
  const wrote = d.store.keepLogin(origin, { username, password }, d.now());
  if (!wrote.ok) return `login: ${wrote.error.message}`;
  d.bus.emit({ type: 'login.kept', origin });
  return `login: kept for ${origin} as ${username} — a goal there signs in by itself; /login forget ${origin} drops it`;
};

export const loginSaid = (rest: readonly string[], d: LoginDeps): Promise<string> => {
  const [first, second] = rest;
  if (first === undefined || first === '') return Promise.resolve(listed(d.store));
  if (first === FORGET) return Promise.resolve(second === undefined ? `login: /login ${FORGET} <site>` : forgotten(d, second));
  const origin = originOf(first);
  return origin === null ? Promise.resolve(`login: not a site: ${first} — ${USAGE}`) : kept(d, origin);
};
