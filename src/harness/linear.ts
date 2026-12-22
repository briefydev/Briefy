// **Linear issues in, merged PRs out**: the GitHub issue door (`issues.ts`) for a team that plans in Linear, on the
// same look. Off until connected: `/linear connect` keeps the key sealed (`memory/store-secrets.ts`), `/linear team ENG`
// binds this repo to a team, and only then is Linear asked anything — every two minutes, for the team's open issues
// labelled `briefy`. Plain `fetch` to its GraphQL API; no SDK. Its PR body says `Fixes ENG-12` from the kept issue
// (`pr-body.ts`), so Linear's GitHub link closes it at the merge. Another Briefy's answer is read by its words, not the
// HTML mark GitHub keeps (`OWN_MARK`): Linear's editor may drop an HTML comment.
import { markedIssues, openIssues, sayOnIssue, type Dial, type LinearIssue as Issue } from '../clients/linear.js';
import { fitted } from '../core/fit.js';
import { ok, type Result } from '../core/result.js';
import { ON_IT, takeFrom, type FileIssue, type Tracker } from './issues.js';
import { everyLook, type Looks } from './looks.js';

const LABEL = 'briefy';
const EVERY_MS = 120_000;
const BODY_CHARS = 4000;
/** The sealed store's name for the key. */
export const LINEAR_DOOR = 'linear';

/** The line a task filed from an issue carries, so its worker knows the issue; its PR closes it from the kept issue. */
export const linearRef = (identifier: string): string => `Linear issue ${identifier}`;

/** The line an issue is filed as: its title, its words, and the reference its PR fixes. */
const lineOf = (i: Issue): string => [i.title, '', fitted(i.description ?? '', BODY_CHARS, () => `the rest is on ${linearRef(i.identifier)}`), '', linearRef(i.identifier)].join('\n');

/** `key` and `team` are read at every look; `file` is the front's door, and absent — no front up — nothing is taken. */
export type LinearDeps = Parameters<typeof takeFrom>[0] & { readonly key: () => string | null; readonly team: () => Promise<string | null>; readonly file: () => FileIssue | null; readonly dial?: Dial; readonly everyMs?: number };

/** The team's issues as the intake reads them. Which carry another Briefy's words is asked once a look, of Linear's own filter. */
const linear = (at: { readonly key: string; readonly dial: Dial }, team: string): Tracker<Issue> => {
  let marked: Promise<Result<ReadonlySet<string>, string>> | null = null;
  const everyMarked = async (): Promise<Result<ReadonlySet<string>, string>> => { const r = await markedIssues(at, { team, label: LABEL, mark: ON_IT }); return r.ok ? ok(new Set(r.value.map((i) => i.id))) : r; };
  return {
    about: `Linear issues of ${team}`,
    open: () => openIssues(at, { team, label: LABEL }),
    ref: (i) => ({ tracker: 'linear', id: i.id, closes: `Fixes ${i.identifier}` }),
    name: (i) => i.identifier,
    line: lineOf,
    marked: async (i) => { const all = await (marked ??= everyMarked()); return all.ok ? ok(all.value.has(i.id)) : all; },
    say: (i, words) => sayOnIssue(at, i.id, words),
  };
};

export const takeLinear = (d: LinearDeps): Looks => everyLook(async (away) => {
  const key = d.key(), team = key === null ? null : await away(d.team()), file = d.file();
  if (key !== null && team !== null && file !== null) await takeFrom(d, linear({ key, dial: d.dial ?? fetch }, team), file, away);
}, d.everyMs ?? EVERY_MS, 'linear');
