// How a CLI's agents sign in: its vendor's own way, asked of the CLI or of Briefy (`RoomDoor.signedIn`) and never read out of
// or copied from a CLI's store; or a key made for its agents, which `/drive login <cli>` asks for and keeps sealed.
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { AdapterId, RoomDoor } from '../workers/adapter.js';
import type { Asker } from './ask.js';
import type { RoomCliOffer, Rooms } from './rooms-api.js';
import { asRefusal, deviceSignIn, type DeviceDeps, type Opens } from './room-device-login.js';
import { AGENTS_KEY, cliFace, paysFor, YOUR_KEY } from '../providers/index.js';
import { sharedKeyFor } from '../providers/keys.js';
import { loginAsks, OWN_SIGN_INS, paysFirst, paysItself, type LoginAsks } from '../workers/own-login.js';
import { onPlanOf, planElsewhere } from '../providers/logins.js';

/** Where a CLI's rooms keep their long-lived login in the sealed store: `room-login:<adapter>`. */
const LOGIN_DOOR = 'room-login:';

/** The key you gave this CLI's agents, sealed in the store; null where you gave none. */
const roomToken = (store: Pick<Store, 'doorOf'>, cli: AdapterId): string | null => store.doorOf(`${LOGIN_DOOR}${cli}`);

/** The key this CLI's agents take, where the version last read here runs on one. */
const loginOf = (door: RoomDoor | undefined): RoomDoor['login'] => (door?.readsKey?.() === false ? undefined : door?.login);
/** The same, its version read again where that decides it: the CLI may have been updated since. */
const loginNow = async (door: RoomDoor | undefined): Promise<RoomDoor['login']> => { if (door?.readsKey !== undefined) await tryCatch(() => door.ready()); return loginOf(door); };
/** The key a room of this CLI opens on: the one given for its agents, else the user's own API key that its CLI reads under the
 *  same variable (`providers/keys.ts sharedKeyFor`). A room holds only a stand-in for it (`login-mask.ts`), but Cursor's holds the key itself. */
export const roomKey = (store: Pick<Store, 'doorOf'>, door: RoomDoor | undefined, cli: AdapterId): string | null => door?.readsKey?.() === false ? null : roomToken(store, cli) ?? (door?.login === undefined ? null : sharedKeyFor(door.login.env));

/** What pays for a room of this CLI, by the login it opens on: a key comes before a plan, as in `roomKey`. */
export const roomPays = (store: Pick<Store, 'doorOf'>, door: RoomDoor | undefined, cli: AdapterId): string =>
  loginOf(door) === undefined || roomKey(store, door, cli) === null ? paysFor(cli) : roomToken(store, cli) === null ? YOUR_KEY : AGENTS_KEY;

type Asks = LoginAsks<Pick<Store, 'doorOf'>>;
/** What a room says as it opens where its CLI is not signed in its own way and was given no key: the way that lasts —
 *  one sign-in, which every agent uses after. Empty where it is signed in, or signs in no way of its own. */
export const roomSignIn = async (o: Asks, door: RoomDoor | undefined, cli: AdapterId): Promise<string> => {
  if (roomKey(o.store, door, cli) !== null || door?.signedIn === undefined || (await door.signedIn()) || (await paysItself(door, o))) return '';
  const plan = door.signIn?.plan;
  const once = plan === undefined ? `${cli} isn't signed in on this machine — sign in once, its vendor's own way, and every agent uses it` : `${onPlanOf(cliFace(cli).name, plan)} — + in Briefy asks your OK once, and every agent uses it`;
  return `${once}${door.login === undefined ? '' : `, or /drive login ${cli} gives its agents a key here`}`;
};

/** Why a room of this CLI is refused as it opens, or null: it takes a key made for its agents, none was given, and the user's own
 *  sign-ins do not do (`own-login.ts`). */
export const roomRefused = async (o: Asks, door: RoomDoor | undefined, cli: AdapterId): Promise<string | null> =>
  (await loginNow(door)) === undefined || door?.signedIn !== undefined || roomKey(o.store, door, cli) !== null || (await paysItself(door, o)) ? null : `no ${cli} key here — /drive login ${cli} gives its agents one, made for them`;

/** `/room login <cli>`: the token asked, its shape checked, kept sealed. */
const roomLogin = async (o: { readonly asker: Pick<Asker, 'ask'>; readonly store: Pick<Store, 'keepDoor'> }, door: RoomDoor | undefined, cli: AdapterId): Promise<Result<string, string>> => {
  const asks = await loginNow(door);
  if (asks === undefined) return err(`${cli} signs in its own way here — it takes no key`);
  return keepToken(o, door, cli, await o.asker.ask(cardAsks(asks), [], { kind: 'question', secret: true }));
};

/** What the card asks, with the whole address of the page that makes one, where its vendor has one. */
const cardAsks = (login: NonNullable<RoomDoor['login']>): string => `Paste ${login.asks.replace(/^an? /u, 'your ')}\n${login.make === undefined ? '' : `From ${login.make} · `}stays on this machine${login.note === undefined ? '' : `. ${login.note}`}`;

/** A token for this CLI's rooms, from the card or the `+` form's hidden field: its shape checked, and kept sealed. */
const keepToken = (o: { readonly store: Pick<Store, 'keepDoor'> }, door: RoomDoor | undefined, cli: AdapterId, typed: string): Result<string, string> => {
  const token = typed.trim();
  if (door?.login === undefined) return err(`${cli} signs in its own way here — it takes no key`);
  if (token === '') return err('nothing kept — no token');
  if (!door.login.shape.test(token)) return err(`not kept — ${door.login.refused ?? `that is not a token ${cli} makes`}`);
  const kept = o.store.keepDoor(`${LOGIN_DOOR}${cli}`, token, Date.now());
  return kept.ok ? ok(`kept sealed on this machine — every ${cli} agent opened from now runs on it`) : err(kept.error.message);
};

/** Where a CLI's agents stand on a login, for the `+` form and for an opening. `{}`: ready. `signs-in`: its vendor's
 *  sign-in (`signIn`) runs before the room opens. `key`: it runs on a key you make, which the form asks for (`asks`). */
export type RoomWay = { readonly login?: 'signs-in' | 'key'; readonly signIn?: { readonly command: string; readonly args: readonly string[]; readonly headless?: readonly string[]; /** `RoomSignIn.plan`: the screen asks your OK for it, never says you are signed out (task row 111). */ readonly plan?: string }; readonly asks?: string; readonly make?: string; readonly note?: string; /** What pays, where it is none that Briefy holds. */ readonly paid?: string };

const keyed = (door: RoomDoor | undefined, login = loginOf(door)): RoomWay => (login === undefined ? {} : { login: 'key', asks: login.asks, ...(login.make === undefined ? {} : { make: login.make }), ...(login.note === undefined ? {} : { note: login.note }) });

// Its login command rides every answer: a room whose CLI shows its login screen anyway signs in on it (`ui/status.ts`).
const signInOf = (program: RoomDoor['signIn']): RoomWay => (program === undefined ? {} : { signIn: { command: program.command, args: program.args, ...(program.headless === undefined ? {} : { headless: program.headless }), ...(program.plan === undefined ? {} : { plan: program.plan }) } });
const roomWay = async (o: Asks, door: RoomDoor | undefined, cli: AdapterId): Promise<RoomWay> => {
  const signIn = signInOf(door?.signIn), key = roomKey(o.store, door, cli);
  if (await paysFirst(door, o, key)) return { ...signIn, paid: OWN_SIGN_INS };
  if (key !== null) return signIn;
  if (door?.signedIn === undefined) return keyed(door);
  if (await door.signedIn()) return signIn;
  return door.signIn === undefined ? keyed(door) : { login: 'signs-in', ...signIn };
};

type Kept = Parameters<typeof roomGate>[0];
const askedBy = (o: Kept, by: Parameters<Rooms['ways']>[0], runsOpen: (taskId: string) => boolean): Kept => loginAsks(o, () => typeof by === 'function' || (by !== undefined && runsOpen(by)));
/** What the rooms answer of a CLI's login (`rooms-api.ts Rooms`). */
export const roomLogins = (
  o: Kept & { readonly asker: Pick<Asker, 'ask' | 'answer'> }, doorOf: (cli: AdapterId) => RoomDoor | undefined, clis: () => readonly RoomCliOffer[], runsOpen: (taskId: string) => boolean = () => false,
): Pick<Rooms, 'login' | 'signIn' | 'ways' | 'gate' | 'device'> => ({
  login: (cli) => roomLogin(o, doorOf(cli), cli),
  signIn: (cli, by) => roomSignIn(askedBy(o, by, runsOpen), doorOf(cli), cli),
  ways: (by) => Promise.all(clis().map(async (c) => ({ ...c, ...(await roomWay(askedBy(o, by, runsOpen), doorOf(c.id), c.id)) }))),
  gate: (cli, key, by) => roomGate(askedBy(o, by, runsOpen), doorOf(cli), cli, key),
  device: (cli, way, then) => signInElsewhere(o, { door: doorOf(cli), cli, way }, then),
});

/** An opening from a client with no terminal to hand a login to: a CLI with a device grant signs in from a card
 *  (`room-device-login.ts`) and the room opens after; any other way is said. Always a refusal: nothing is open yet. */
const signInElsewhere = async (o: DeviceDeps, r: { readonly door: RoomDoor | undefined; readonly cli: AdapterId; readonly way: RoomWay }, then: Opens): Promise<Result<string, string>> => {
  const { name } = cliFace(r.cli);
  if (r.way.login === 'key') return err(`${name} runs on a key here — /drive login ${r.cli} asks for it on a card, or + in Briefy takes it`);
  const program = r.door?.signIn;
  const unattended = program?.unattended;
  if (program?.plan !== undefined) return err(planElsewhere(name, program.plan));
  if (program === undefined || unattended === undefined) return err(`${name} isn't signed in on this machine — + in Briefy on a terminal signs it in, once, for every agent`);
  return asRefusal(await deviceSignIn(o, { command: program.command, ...unattended }, { cli: r.cli, name }, then));
};

/** A room's opening, gated: its CLI's version read again where that decides whether it takes a key, a key typed in the form kept;
 *  then null where the room opens, or the way it waits on, its login to run or a key to take, which the client acts on. */
const roomGate = async (o: LoginAsks<Pick<Store, 'doorOf' | 'keepDoor'>>, door: RoomDoor | undefined, cli: AdapterId, key: string | undefined): Promise<Result<RoomWay | null, string>> => {
  await loginNow(door);
  if (key !== undefined && key.trim() !== '' && door?.readsKey?.() !== false) {
    const kept = keepToken(o, door, cli, key);
    if (!kept.ok) return kept;
  }
  const way = await roomWay(o, door, cli);
  return ok(way.login === undefined ? null : way);
};
