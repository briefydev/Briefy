// What a brief may never carry: the identity of the account a model is signed in to (T60 row 1).
//
// The developer drive, 2026-09-21. Task #3 — *"add an MIT LICENSE"* — was compiled into an Accept line reading
// *"SHALL name the-account@mail.example's associated copyright holder"*, and a LICENSE and a 48-line test
// carrying that address were committed on the task branch. The address is the **plan account's**. It is not
// git's `user.email` in that checkout, not the other login's, and it appears nowhere in the repo, in the project
// card or in the line the developer typed: it arrives with the vendor SDK's own session prompt, and the
// supervisor's model read it as a fact about the work.
//
// Two halves, because either alone is only a promise. The calls are **told** what they may use — the repo, the
// card and the line, and nothing of their own (`spec-expand.ts` RULES, `arbiter.ts` PREFIX). And the brief is
// **read** before it is filed: an address this repo cannot account for stops the task on the row, where the
// developer can answer it. A refusal before the brief is written is a refusal before a worker, and so before a
// commit — which is the only place this can be caught without asking a reviewer to notice an address.
import { gitIn } from '../workers/worktree.js';

/** An email address as anything writes one. Deliberately plain: this is a *tripwire*, not a parser — what it
 *  catches is held up against what this repo can account for, so a false catch costs one question on a card.
 *
 *  Its domain is found from its `@`, and its name read back to the start of its run (row 41): as one regex, every
 *  letter of a run with no `@` after it began a name, and a 20k word cost the square of it. The same addresses. */
const DOMAIN = /@[\w-]+(?:\.[\w-]+)+/giu;
const NAMED = /[\w.+-]/iu;

export const addressesIn = (text: string): readonly string[] => {
  const found: string[] = [];
  let from = 0;
  for (const m of text.matchAll(DOMAIN)) {
    let start = m.index;
    while (start > from && NAMED.test(text[start - 1] ?? '')) start -= 1;
    if (start === m.index) continue;
    from = m.index + m[0].length;
    found.push(text.slice(start, from).toLowerCase());
  }
  return [...new Set(found)];
};

/** How far back the log is read for the people who have written here. Enough that a repo with a handful of
 *  contributors accounts for all of them, and short enough to be one cheap git call. */
const AUTHORS = 50;

const cleaned = (lines: readonly string[]): readonly string[] => [...new Set(lines.map((l) => l.trim().toLowerCase()).filter((l) => l !== ''))];

/** **The addresses this repo can account for**: the identity git commits under here, and everyone who has
 *  written in it. A repo with no commits and no configured identity accounts for none, which is the right
 *  answer — a brand-new folder has no address of its own, so any address in its spec came from somewhere else. */
export const repoAddresses = async (cwd: string): Promise<readonly string[]> => {
  const configured = await gitIn(cwd, ['config', '--get', 'user.email']);
  const written = await gitIn(cwd, ['log', '-n', String(AUTHORS), '--format=%ae%n%ce']);
  return cleaned([...(configured.ok ? [configured.value] : []), ...(written.ok ? written.value.split('\n') : [])]);
};

/** The first address in the spec that nobody here can account for — or '' where every one of them is the repo's
 *  own or was in what the developer asked for. The line and the card are theirs: an address they typed is an
 *  instruction, and an address the project card records is this project's. */
export const strangerIn = (o: { readonly named: readonly string[]; readonly asked: string; readonly repo: readonly string[] }): string => {
  const theirs = new Set([...o.repo, ...addressesIn(o.asked)]);
  return o.named.find((a) => !theirs.has(a)) ?? '';
};

/** What the row says when one is found. It names the address, says where it came from, and leaves the developer
 *  the one move that settles it — never a brief rewritten quietly around an address nobody chose. */
export const whyStranger = (address: string): string =>
  `the spec names ${address}, which is not this repo’s and not in what you asked for — it came from the account a model is signed in to, not from the repo, the project card or your line; say whose it should be and /resume`;

/** The same code gate for either spec writer; address-free specs read no git identity or history. */
export const specAddressRefusal = async (text: string, asked: string, cwd: string): Promise<string> => {
  const named = addressesIn(text);
  const stranger = named.length === 0 ? '' : strangerIn({ named, asked, repo: await repoAddresses(cwd) });
  return stranger === '' ? '' : whyStranger(stranger);
};
