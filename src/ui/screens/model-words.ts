// How a model is said wherever one is shown — the picker's rows and the settings dialog's models tab — so the two can
// never name the same model two ways (R7). Split out of `cockpit-modals.ts` when the settings dialog came to need it.
import type { Role } from '../../core/roles.js';
import type { FrontListResult } from '../../core/rpc.js';
import { shortOf, shortOfIdentity } from '../../providers/models.js';
import { windowWord } from '../../providers/local-window.js';
import { paidByKey } from '../../providers/keys.js';

type Front = FrontListResult['fronts'][number];
type RoleRow = FrontListResult['roles'][number];

/** Why a role runs what it does, in the words the daemon decided with (`harness/roles.ts reasonOf`), so a row here
 *  and `/role` cannot disagree. A daemon older than the word sends its rule instead. */
const whyOf = (row: RoleRow): string => row.said ?? row.by;

/** Whether a picker row is the **current** one, and why. For **you** it is the front's own selection; for every
 *  other role it is the row that stands for what that role runs on (`fronts.roles[].front`). It used to be
 *  `x.selected` whatever role was open — so picking a worker model showed the tick still sitting on the front's
 *  row, which reads as "nothing was saved" (§6). */
export const currentOf = (x: Front, role: Role, row: RoleRow | undefined): { readonly current: boolean; readonly why: string } => {
  if (role === 'front') return { current: x.selected, why: '' };
  if (row?.front !== x.id) return { current: false, why: '' };
  return { current: true, why: [runsOn(x, row), whyOf(row)].filter((w) => w !== '').join(' · ') };
};

/** The model the role runs, where its row names another: an installed CLI's row is on its login's own model, and
 *  the worker it stands for runs `opus-5-5` — the row alone does not say which. */
const runsOn = (x: Front, row: RoleRow): string => {
  const model = row.model.includes(':') ? shortOfIdentity(row.model) : '';
  return model === shortOf(x.model) ? '' : model;
};

/** Where a row's model comes from, in the words this side may use (R18): the family's glyph, then which sign-in
 *  it rides. A model the price table has not met is still a row — the sign-in offers it — and on a key it says
 *  so rather than carrying an invented number (2026-09-16: every model a sign-in offers, not the dated six). */
const RIDE: Readonly<Record<Front['quota'], string>> = { plan: 'plan sign-in', api: 'api key', local: 'on this machine · $0' };
/** Public CLI facts are independent: an installed binary proves neither a login nor its payment method. One fact a
 *  row, the one you choose by: the plan a signed-in CLI is on, else where its sign-in stands. What is not known is not
 *  said: a CLI that gives no sign-in status signs you in itself, and its row says that, never "sign-in unknown". */
const loginSaid = (login: NonNullable<Front['login']>): string => {
  if (login.signedIn === null) return 'uses its own sign-in';
  if (!login.signedIn) return 'signed out';
  if (login.billing === 'api') return 'API key';
  const plan = login.billing === 'plan' ? (login.plan?.trim() ?? '') : '';
  return plan === '' ? 'signed in' : `${plan} plan`;
};

/** What a row says that runs tasks only once its plan is signed in to, and what Enter on it does; '' for every other. */
export const taskSignIn = (x: Front): string => (x.taskOnly === 'sign-in' ? `needs a ${x.login?.plan ?? 'plan'} sign-in to run tasks · ↵ signs in` : '');

/** `said`: the group's heading says the sign-in (`picker-rows.ts`), so the row keeps its glyph and what is its own. */
export const rideOf = (x: Front, o: { readonly said?: boolean; readonly why?: string } = {}): string => {
  const signIn = taskSignIn(x);
  const words = [x.apart ?? '', signIn !== '' ? signIn : x.login === undefined ? (o.said === true ? '' : RIDE[x.quota]) : loginSaid(x.login), x.quota === 'api' && !x.priced ? 'price unknown' : '', x.window === undefined ? '' : windowWord(x.window), o.why ?? ''].filter((w) => w !== '');
  return [x.mark, words.join(' · ')].filter((w) => w !== '').join(' ');
};

/** A model's name as a row shows it: the short name where the sign-in gave one. */
export const modelName = (x: Front): string => (x.short === '' ? x.model : x.short);

/** The row of the installed CLI a model's row belongs to: `acp:<cli>` for an agent chat, `<family>:cli` for the rest. */
export const cliRowOf = (id: string): string => {
  const [family = '', name = ''] = id.split(':');
  return family === 'acp' ? `${family}:${name}` : `${family}:cli`;
};

/** A row's sign-in: its own, or that of the installed CLI it runs on. */
export const loginOf = (x: Front, fronts: readonly Front[]): Front['login'] => x.login ?? fronts.find((f) => f.id === cliRowOf(x.id))?.login;
/** A key pays the row: one of yours, or the one its installed CLI is signed in with. */
export const keyPaid = (x: Front, fronts: readonly Front[]): boolean => paidByKey({ quota: x.quota, login: loginOf(x, fronts) });

/** The picker's heading for a row: your installed CLIs, then each one's models under its own name — so no row repeats
 *  `installed CLI` or `own login` after its own. Task-only models say what pays: the same CLI's models can stand beside
 *  them on another login. Undefined: the heading of how it is paid (`picker-rows.ts`). */
export const groupOf = (x: Front, all: readonly Front[]): string | undefined => {
  if (x.login !== undefined) return 'installed CLIs';
  const cli = all.find((f) => f.id === cliRowOf(x.id));
  if (cli === undefined || cli === x) return undefined;
  return [`${rowName(cli)} models`, ...(x.taskOnly === undefined || x.paid === undefined ? [] : [x.paid])].join(' · ');
};

/** A row's name under such a heading: what the heading says is not said again. */
export const rowName = (x: Front): string => modelName(x).replace(/ · (?:installed CLI|own login)$/u, '');

/** What a role runs on now, and why — the row the picker would mark current — or null before the list is read. */
export const standingFor = (fronts: FrontListResult, role: Role): { readonly front: Front; readonly why: string } | null => {
  const row = fronts.roles.find((r) => r.role === role);
  for (const x of fronts.fronts) {
    const is = currentOf(x, role, row);
    if (is.current) return { front: x, why: is.why };
  }
  return null;
};
