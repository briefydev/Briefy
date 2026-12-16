// **A goal is cut from what origin has, not from a stale checkout** (plan step 2, 2026-10-13). A goal's branch was cut
// from the HEAD of the owner's checkout — a `dev` 162 commits behind `origin/dev` — and its workers hunted for code only
// origin had. Now, before it is cut, the branch the checkout is on is read against its upstream (`base-sync.ts
// freshness`): level with it, or with none, it is cut as before. Behind, a card asks where to cut it. Where nobody is
// asked — full-auto, a kept `never ask me` — it is decided and said (the owner's pick): behind only, from the upstream,
// which holds everything the checkout has; with commits of its own too, from the checkout, which keeps them.
import { plural } from '../core/words.js';
import { freshness, type Freshness } from './base-sync.js';
import type { Dialled as Deps } from './ceiling.js';
import { nobodyAskedFor } from './never.js';
import { workNamed } from './review-name.js';

/** The second answer: the checkout's branch, as it stands. */
const yours = (f: Freshness): string => `${f.branch} as it is`;

const question = (f: Freshness, work: string): string =>
  `${f.branch} is ${plural(f.behind, 'commit')} behind ${f.upstream}${f.ahead === 0 ? '' : `, and has ${plural(f.ahead, 'commit')} of its own`}. Cut the branch for ${work} from:`;

const consequences = (f: Freshness, work: string): Readonly<Record<string, string>> => ({
  [f.upstream]: f.ahead === 0 ? `${work} starts where ${f.upstream} is; the ${plural(f.behind, 'commit')} ${f.branch} lacks land with it` : `${work} starts where ${f.upstream} is, without your ${plural(f.ahead, 'commit')}`,
  [yours(f)]: `${work} starts from your ${f.branch}, without the ${plural(f.behind, 'commit')} on ${f.upstream}`,
});

/** What full-auto takes, and says: the upstream where it holds all the checkout has, else the checkout. */
const decided = (d: Deps, goalId: string, f: Freshness, o: { readonly work: string; readonly rule: string; readonly when: string }): string | undefined => {
  const from = f.ahead === 0 ? f.at : undefined;
  const { work } = o;
  const what = from === undefined ? `cut the branch for ${work} from your ${f.branch}, ${plural(f.behind, 'commit')} behind ${f.upstream} — \`git pull\` brings them in` : `cut the branch for ${work} from ${f.upstream} — your ${f.branch} is ${plural(f.behind, 'commit')} behind it`;
  d.bus.emit({ type: 'supervisor.decided', taskId: goalId, what: `${what}${o.when}`, outcome: 'allowed', rule: o.rule, lift: '', until: 0, routine: false });
  return from;
};

/** Where goal `goalId`'s branch is cut: a commit, or undefined for the checkout's HEAD as before. */
export const goalBase = async (d: Deps, goalId: string): Promise<string | undefined> => {
  const f = await freshness(d.repo);
  if (f === null || f.behind === 0) return undefined;
  const work = workNamed(goalId, '', d.store);
  const nobody = nobodyAskedFor(d.store, d.repo, d.dial());
  if (nobody !== null) return decided(d, goalId, f, { work, rule: nobody.rule, when: '' });
  const answer = await d.asker.ask(question(f, work), [f.upstream, yours(f)], { kind: 'question', dialTakes: true, consequences: consequences(f, work) });
  if (answer === f.upstream) return f.at;
  if (answer === yours(f)) return undefined;
  // Nobody there to answer, or the dial moved to full-auto under the card: as full-auto would, and said so.
  return decided(d, goalId, f, { work, rule: '', when: ' — nobody answered the card' });
};
