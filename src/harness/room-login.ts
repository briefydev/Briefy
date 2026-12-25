// How a CLI's agents sign in (rooms P1b, task row 4; task row 106): its vendor's own way — the first CLI reads your own login,
// Codex runs on Briefy's Sign in with ChatGPT plan or your key — asked of the CLI or of Briefy (`RoomDoor.signedIn`),
// never read out of a CLI's store and never copied; or a key you made for its agents, which `/drive login <cli>` asks for
// on a card that echoes dots, checks its shape and keeps sealed — never a model's to see. Split from `rooms.ts` at the
// 300-line rule (R6).
import { err, ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { AdapterId, RoomDoor } from '../workers/adapter.js';
import type { Asker } from './ask.js';
import type { RoomCliOffer, Rooms } from './rooms-api.js';
import { asRefusal, deviceSignIn, type DeviceDeps, type Opens } from './room-device-login.js';
import { AGENTS_KEY, cliFace, paysFor, YOUR_KEY } from '../providers/index.js';
import { sharedKeyFor } from '../providers/keys.js';
import { onPlanOf, planElsewhere } from '../providers/logins.js';

/** Where a CLI's rooms keep their long-lived login in the sealed store: `room-login:<adapter>`. */
const LOGIN_DOOR = 'room-login:';

/** The key you gave this CLI's agents, sealed in the store; null where you gave none. */
const roomToken = (store: Pick<Store, 'doorOf'>, cli: AdapterId): string | null => store.doorOf(`${LOGIN_DOOR}${cli}`);

/** The key a room of this CLI opens on: the one you gave its agents, else your own API key Briefy holds for the vendor its CLI
 *  reads under the same variable (task row 109, `providers/keys.ts sharedKeyFor`) — one key pasted once, every agent that
 *  takes it. A room still holds only a stand-in for it (`login-mask.ts`). */
export const roomKey = (store: Pick<Store, 'doorOf'>, door: RoomDoor | undefined, cli: AdapterId): string | null => roomToken(store, cli) ?? (door?.login === undefined ? null : sharedKeyFor(door.login.env));

/** What pays for a room of this CLI, by the login it opens on: a key comes before a plan, as in `roomKey`. */
export const roomPays = (store: Pick<Store, 'doorOf'>, door: RoomDoor | undefined, cli: AdapterId): string =>
  door?.login === undefined || roomKey(store, door, cli) === null ? paysFor(cli) : roomToken(store, cli) === null ? YOUR_KEY : AGENTS_KEY;

/** Whether this CLI signs in its vendor's own way and has not: what a room is told and the form offers a sign-in for. */
const unsigned = async (door: RoomDoor | undefined): Promise<boolean> => door?.signedIn !== undefined && !(await door.signedIn());

/** What a room says as it opens where its CLI is not signed in its own way and was given no key: the way that lasts —
 *  one sign-in, which every agent uses after. Empty where it is signed in, or signs in no way of its own. */
export const roomSignIn = async (o: { readonly store: Pick<Store, 'doorOf'> }, door: RoomDoor | undefined, cli: AdapterId): Promise<string> => {
  if (roomKey(o.store, door, cli) !== null || !(await unsigned(door))) return '';
  const plan = door?.signIn?.plan;
  const once = plan === undefined ? `${cli} isn't signed in on this machine — sign in once, its vendor's own way, and every agent uses it` : `${onPlanOf(cliFace(cli).name, plan)} — + in Briefy asks your OK once, and every agent uses it`;
  return `${once}${door?.login === undefined ? '' : `, or /drive login ${cli} gives its agents a key here`}`;
};

/** Why a room of this CLI is refused as it opens: it runs on a key you make alone — your own sign-in is never read or
 *  copied into it (Gemini's, task row 26; Copilot's and Cursor's, task row 106) — and its agents were given none. Null:
 *  it opens. */
export const roomRefused = (o: { readonly store: Pick<Store, 'doorOf'> }, door: RoomDoor | undefined, cli: AdapterId): string | null =>
  door?.login === undefined || door.signedIn !== undefined || roomKey(o.store, door, cli) !== null ? null : `no ${cli} key here — /drive login ${cli} gives its agents one, made for them`;

/** `/room login <cli>`: the token asked, its shape checked, kept sealed. */
const roomLogin = async (o: { readonly asker: Pick<Asker, 'ask'>; readonly store: Pick<Store, 'keepDoor'> }, door: RoomDoor | undefined, cli: AdapterId): Promise<Result<string, string>> => {
  const asks = door?.login;
  if (asks === undefined) return err(`${cli} signs in its own way here — it takes no key`);
  return keepToken(o, door, cli, await o.asker.ask(cardAsks(asks), [], { kind: 'question', secret: true }));
};

/** What the card asks, with the page that makes one where its vendor has one (task row 108): the `+` form links it under
 *  its field (`new-form-modal.ts makeRow`), and a card wraps its words, so it says the whole address. */
const cardAsks = (login: NonNullable<RoomDoor['login']>): string => `Paste ${login.asks.replace(/^an? /u, 'your ')}\n${login.make === undefined ? '' : `From ${login.make} · `}stays on this machine`;

/** A token for this CLI's rooms — asked on `/room login`'s card, or typed in the `+` form's hidden field — its shape
 *  checked and kept sealed where `/room login` keeps it. */
const keepToken = (o: { readonly store: Pick<Store, 'keepDoor'> }, door: RoomDoor | undefined, cli: AdapterId, typed: string): Result<string, string> => {
  const token = typed.trim();
  if (door?.login === undefined) return err(`${cli} signs in its own way here — it takes no key`);
  if (token === '') return err('nothing kept — no token');
  if (!door.login.shape.test(token)) return err(`not kept — ${door.login.refused ?? `that is not a token ${cli} makes`}`);
  const kept = o.store.keepDoor(`${LOGIN_DOOR}${cli}`, token, Date.now());
  return kept.ok ? ok(`kept sealed on this machine — every ${cli} agent opened from now runs on it`) : err(kept.error.message);
};

/** **Sign in on the fly** (2026-10-05): where a CLI's agents stand on a login, as the `+` form shows it on the CLI's row
 *  and as a room's opening asks. Nothing (`{}`): ready — signed in its vendor's own way, or a key its agents were given.
 *  `signs-in`: not yet, and its vendor's sign-in (`signIn`) runs as you before the room opens — once, for every agent
 *  after. `key`: it runs on a key you make, and the form takes it in a hidden field (`asks` says which). Asked of the CLI
 *  or of Briefy (`RoomDoor.signedIn`, task row 106) — never read out of a CLI's own store. */
export type RoomWay = { readonly login?: 'signs-in' | 'key'; readonly signIn?: { readonly command: string; readonly args: readonly string[]; readonly headless?: readonly string[]; /** `RoomSignIn.plan`: the screen asks your OK for it, never says you are signed out (task row 111). */ readonly plan?: string }; readonly asks?: string; readonly make?: string };

const keyed = (door: RoomDoor | undefined): RoomWay => (door?.login === undefined ? {} : { login: 'key', asks: door.login.asks, ...(door.login.make === undefined ? {} : { make: door.login.make }) });

const roomWay = async (o: { readonly store: Pick<Store, 'doorOf'> }, door: RoomDoor | undefined, cli: AdapterId): Promise<RoomWay> => {
  const program = door?.signIn;
  // Its login command rides every answer: a room whose CLI shows its login screen anyway signs in on it (`ui/status.ts`).
  const signIn: RoomWay = program === undefined ? {} : { signIn: { command: program.command, args: program.args, ...(program.headless === undefined ? {} : { headless: program.headless }), ...(program.plan === undefined ? {} : { plan: program.plan }) } };
  if (roomKey(o.store, door, cli) !== null) return signIn;
  if (door?.signedIn === undefined) return keyed(door);
  if (await door.signedIn()) return signIn;
  return program === undefined ? keyed(door) : { login: 'signs-in', ...signIn };
};

/** What the rooms answer of a CLI's login (`rooms-api.ts Rooms`): `/room login`, the sentence a room opens with, the
 *  `+` form's offers each with its way, and the gate in front of an opening. */
export const roomLogins = (
  o: { readonly asker: Pick<Asker, 'ask' | 'answer'>; readonly store: Pick<Store, 'doorOf' | 'keepDoor'> },
  doorOf: (cli: AdapterId) => RoomDoor | undefined,
  clis: () => readonly RoomCliOffer[],
): Pick<Rooms, 'login' | 'signIn' | 'ways' | 'gate' | 'device'> => ({
  login: (cli) => roomLogin(o, doorOf(cli), cli),
  signIn: (cli) => roomSignIn(o, doorOf(cli), cli),
  ways: () => Promise.all(clis().map(async (c) => ({ ...c, ...(await roomWay(o, doorOf(c.id), c.id)) }))),
  gate: (cli, key) => roomGate(o, doorOf(cli), cli, key),
  device: (cli, way, then) => signInElsewhere(o, { door: doorOf(cli), cli, way }, then),
});

/** An opening from a client with no terminal to hand a login to (the phone, `briefy say`): a CLI that signs in by a
 *  device grant signs in from a card (`room-device-login.ts`), and the room opens once it has; any other way is said,
 *  and nothing opens. Always a refusal: nothing is open yet. */
const signInElsewhere = async (o: DeviceDeps, r: { readonly door: RoomDoor | undefined; readonly cli: AdapterId; readonly way: RoomWay }, then: Opens): Promise<Result<string, string>> => {
  const { name } = cliFace(r.cli);
  if (r.way.login === 'key') return err(`${name} runs on a key here — /drive login ${r.cli} asks for it on a card, or + in Briefy takes it`);
  const program = r.door?.signIn;
  const unattended = program?.unattended;
  if (program?.plan !== undefined) return err(planElsewhere(name, program.plan));
  if (program === undefined || unattended === undefined) return err(`${name} isn't signed in on this machine — + in Briefy on a terminal signs it in, once, for every agent`);
  return asRefusal(await deviceSignIn(o, { command: program.command, ...unattended }, { cli: r.cli, name }, then));
};

/** A room's opening, gated (the `+` form's Enter, `/drive <cli>`): a key typed in the form is kept first; then null
 *  where the room opens, or the way it waits on — its login to run, or a key to take — which the client acts on. */
const roomGate = async (o: { readonly store: Pick<Store, 'doorOf' | 'keepDoor'> }, door: RoomDoor | undefined, cli: AdapterId, key: string | undefined): Promise<Result<RoomWay | null, string>> => {
  if (key !== undefined && key.trim() !== '') {
    const kept = keepToken(o, door, cli, key);
    if (!kept.ok) return kept;
  }
  const way = await roomWay(o, door, cli);
  return ok(way.login === undefined ? null : way);
};
