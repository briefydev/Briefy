// **The picker says how you pay once, above the rows that pay that way** (task row 125; the owner: "even the first time user
// should be able to use it smoothly"). Each row said `plan sign-in` or `api key` after its model, or one line under the
// list said it for all; now the rows stand in three groups — your plans, this machine, your API keys — in the order the
// daemon lists them (`providers/front.ts listCandidates`), so the bar walks them as they are drawn. The keys you can add
// close the last group. On the first start the dialog is a welcome: one line, no role chips.
import { bold, c, type Cell } from '../paint/model.js';
import { inkOf } from '../theme.js';
import { BLANK, options, quiet, type Option } from './dialog.js';
import { iconPrefix } from '../paint/icons.js';
import { KEY_FROM } from '../../providers/shell-keys.js';

/** How a row is paid for. */
export type Paid = 'plan' | 'local' | 'api';

const HEADING: Readonly<Record<Paid, string>> = { plan: 'your plans', local: 'on this machine · free', api: 'API keys' };

const heading = (paid: Paid, planHeading: string | undefined, apiHeading: string | undefined): string => paid === 'plan' ? planHeading ?? HEADING.plan : paid === 'api' ? apiHeading ?? HEADING.api : HEADING[paid];

/** **The API keys' heading names a key from your shell** (2026-12-11, an outside review): a shell's key wins over a pasted
 *  one, as each vendor's own CLI lets it, so the picker says which is used rather than leave a bill to surprise. */
export const apiHeadingOf = (keys: readonly { readonly name: string; readonly state: string; readonly source: string }[] = []): string =>
  [HEADING.api, ...keys.filter((k) => k.state === 'on' && k.source === 'env').map((k) => `${k.name} ${KEY_FROM.env}`)].join(' · ');

const identified = (rows: readonly (readonly Cell[])[], identity: { readonly id: string; readonly mark: string } | undefined): readonly (readonly Cell[])[] =>
  identity === undefined ? rows : rows.map((row) => row.flatMap((cell) => iconPrefix(cell, identity)));

/** The rows, with a quiet heading where how they are paid for changes, and which option each row stands for. */
export const groupedRows = (o: { readonly items: readonly Option[]; readonly paid: readonly Paid[]; readonly bar: number; readonly room: number; readonly explanations?: readonly (string | undefined)[]; readonly planHeadings?: readonly (string | undefined)[]; readonly apiHeading?: string; readonly identities?: readonly { readonly id: string; readonly mark: string }[] }): { readonly cells: readonly (readonly Cell[])[]; readonly picks: readonly (number | null)[] } => {
  const drawn = options(o.items, { bar: o.bar, room: o.room, kind: 'opened' }).map((rows, i) => identified(rows, o.identities?.[i]));
  const headings = o.paid.map((paid, i) => heading(paid, o.planHeadings?.[i], o.apiHeading));
  const cells: (readonly Cell[])[] = [];
  const picks: (number | null)[] = [];
  drawn.forEach((rows, i) => {
    const title = headings[i];
    if (title !== undefined && title !== headings[i - 1]) {
      const head = i === 0 ? [] : [BLANK];
      for (const row of [...head, [bold(c(inkOf('overlay1'), ` ${title}`))]]) {
        cells.push(row);
        picks.push(null);
      }
    }
    for (const row of rows) {
      cells.push(row);
      picks.push(i);
    }
    const explanation = o.explanations?.[i];
    if (explanation !== undefined && explanation !== '') {
      for (const row of quiet(explanation, { room: o.room, kind: 'opened' })) {
        cells.push(row);
        picks.push(null);
      }
    }
  });
  return { cells, picks };
};

/** What a key you can add says beside it: what your plan gives with it, where it gives something — else how it is paid. */
export const offerSaid = (k: { readonly state: string; readonly refused?: boolean | undefined; readonly perk?: string | undefined }): string => {
  // A key that is on and refused by its vendor (2026-11-27): it read `on` everywhere while every call on it failed.
  if (k.refused === true) return 'refused by its vendor · ↵ pastes a new one';
  return k.state === 'off' ? 'off · ↵ turns it on' : (k.perk ?? 'pay as you go');
};
/** The offer's own name: a key to add wears `+`; one you hold — off, or refused — is said by its name. */
export const offerLabel = (k: { readonly name: string; readonly state: string; readonly refused?: boolean | undefined }): string => (k.state === 'off' || k.refused === true ? k.name : `+ ${k.name}`);

/** The first start's one line: what the choice is, that it is not final, and where a model of your own comes from — the
 *  README sells a local model as a way in, and the picker named none (outside test, 2026-12-11). */
export const WELCOME = 'Choose who answers. Change it later with /model. Ollama models show here once pulled; /model add adds a server.';
