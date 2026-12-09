// How a model is said wherever one is shown — the picker's rows and the settings dialog's models tab — so the two can
// never name the same model two ways (R7). Split out of `cockpit-modals.ts` when the settings dialog came to need it.
import type { Role } from '../../core/roles.js';
import type { FrontListResult } from '../../core/rpc.js';
import { shortOf, shortOfIdentity } from '../../providers/models.js';
import { sizesSaid } from '../../harness/roles.js';

type Front = FrontListResult['fronts'][number];
type RoleRow = FrontListResult['roles'][number];

/** What a role row's `by` says on the picker, in three words rather than the ledger's own sentence. Anything
 *  the precedence decides that is not one of these keeps its own words: a row saying `pinned for this repo` is
 *  telling you something you would otherwise go looking for. **Words a first day reads** (first-time walk,
 *  2026-11-28): `follows you` sat on a reviewer that is kept off the worker's model, and `measured in this repo` on a
 *  worker said nothing a newcomer could use. */
const WHY: Readonly<Record<string, string>> = { 'chosen for this role': 'chosen', 'follows the model you chose': 'same as your chat', 'measured in this repo': 'did the most work here', 'fell back': 'fell back — not installed', 'key off': 'your API key is off' };
/** The tester and the reviewer follow your chat's family on a model the worker is not on (`roles.ts independent`). */
const APART = 'never the worker’s model';
const whyOf = (row: RoleRow): string => {
  if (row.sizes !== undefined && row.sizes.length > 0) return `big tasks · ${sizesSaid(row.sizes)}`;
  return (row.role === 'tester' || row.role === 'reviewer') && row.by === 'follows the model you chose' ? APART : WHY[row.by] ?? row.by;
};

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
 *  the worker it stands for runs `opus-5-5` — the row alone did not say which (the owner, 2026-10-29). */
const runsOn = (x: Front, row: RoleRow): string => {
  const model = row.model.includes(':') ? shortOfIdentity(row.model) : '';
  return model === shortOf(x.model) ? '' : model;
};

/** Where a row's model comes from, in the words this side may use (R18): the family's glyph, then which sign-in
 *  it rides. A model the price table has not met is still a row — the sign-in offers it — and on a key it says
 *  so rather than carrying an invented number (2026-09-16: every model a sign-in offers, not the dated six). */
const RIDE: Readonly<Record<Front['quota'], string>> = { plan: 'plan sign-in', api: 'api key', local: 'on this machine · $0' };
/** Public CLI facts are independent: an installed binary proves neither a login nor its payment method. One fact a
 *  row, the one you choose by (2026-11-23, the owner: "most classic minimal instead of showing a lot of text"): the
 *  plan a signed-in CLI is on, else where its sign-in stands. What is not known is not said: a CLI that gives no
 *  sign-in status signs you in itself, and its row says that, never "sign-in unknown" (first-time walk, 2026-11-28). */
const loginSaid = (login: NonNullable<Front['login']>): string => {
  if (login.signedIn === null) return 'uses its own sign-in';
  if (!login.signedIn) return 'signed out';
  if (login.billing === 'api') return 'API key';
  const plan = login.billing === 'plan' ? (login.plan?.trim() ?? '') : '';
  return plan === '' ? 'signed in' : `${plan} plan`;
};

/** `said`: the group's heading says the sign-in (`picker-rows.ts`), so the row keeps its glyph and what is its own. */
export const rideOf = (x: Front, o: { readonly said?: boolean; readonly why?: string } = {}): string => {
  const words = [x.login === undefined ? (o.said === true ? '' : RIDE[x.quota]) : loginSaid(x.login), x.quota === 'api' && !x.priced ? 'price unknown' : '', o.why ?? ''].filter((w) => w !== '');
  return [x.mark, words.join(' · ')].filter((w) => w !== '').join(' ');
};

/** A model's name as a row shows it: the short name where the sign-in gave one. */
export const modelName = (x: Front): string => (x.short === '' ? x.model : x.short);

/** The picker's heading for a row: your installed CLIs, then each one's models under its own name — so no row repeats
 *  `installed CLI` or `own login` after its own. Undefined: the heading of how it is paid (`picker-rows.ts`). */
export const groupOf = (x: Front, all: readonly Front[]): string | undefined => {
  if (x.login !== undefined) return 'installed CLIs';
  const cli = all.find((f) => f.id === `${x.id.slice(0, x.id.indexOf(':') + 1)}cli`);
  return cli === undefined || cli === x ? undefined : `${rowName(cli)} models`;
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
