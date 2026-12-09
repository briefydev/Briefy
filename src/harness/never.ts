// "Never …" rules are enforced, not hoped for (pain 3/8): compiled from memory into a matcher that both the
// permission gate and the vendor's pre-tool hook consult. A rule that names a path, a glob or a command blocks
// every tool call whose input names it.
//
// **This is the deny-only face of `harness/judge.ts`** (P11). It exists because a pre-tool hook has nowhere to
// put a question: it answers allow or deny and the turn carries on, so a rule that says *ask me* can only be
// honoured where there is a card to raise. The grammar, the matching and the counting are the judge's — one
// table, one reading (R7) — and this hands back the denials out of it and lets the asks through.
//
// P12 adds the one rule that is about **who answers** rather than about what may happen: `never ask me`, and
// whether it is in force for the repo doing the asking. Since 2026-09-16 that reading also decides what becomes of
// the cards already up when the dial moves (`dialMovedTo`).
import { realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { compileRule } from '../memory/ratchet.js';
import { compileStanding, judgeOf, rulingOn, type Act } from './judge.js';
import { neverAskOf } from '../memory/rules.js';
import type { Store } from '../memory/store.js';
import type { Asker } from './ask.js';
import type { Profile } from './modes.js';

/** null: allowed; a string: the rule that forbids it, for the worker to read. */
export type Forbid = (tool: string, input: unknown) => string | null;

/** The pure matcher over rule *texts*, for the callers that hold the words and no store. */
export const compileNever = (rules: readonly string[]): Forbid => {
  const table = compileStanding(rules.map((text, i) => ({ id: i, text })));
  return (tool, input) => {
    const ruling = rulingOn(table, { tool, input } satisfies Act);
    return ruling.kind === 'deny' ? ruling.rule : null;
  };
};

/** The paths never-rules name, absolute: what the jail denies outright (M11.2), so a rule about a file holds on a
 *  worker with no pre-tool hook. The ratchet's compiler decides (M12.1): one place says what a rule is. */
export const neverPaths = (rules: readonly string[], root = ''): readonly string[] => [...new Set(rules.flatMap((rule) => compileRule(rule, root).paths))];

/** A real path where it resolves, the path itself where it does not (a symlinked root — `/tmp` → `/private/tmp` on
 *  macOS — must still match, but a named file that is not there yet must not drop out). */
const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** Is `p` inside the worktree `root` — by the path as written (the relative ones were resolved against it) and by
 *  its real path? */
const insideWorktree = (root: string, p: string): boolean => {
  if (root === '') return false;
  const within = (a: string, b: string): boolean => b === a || b.startsWith(a.endsWith(sep) ? a : `${a}${sep}`);
  return within(root, p) || within(real(root), real(p));
};

/** **A never-rule about a file in the repo means "do not change it", not "pretend it is gone"** (row 41, 2026-10-02).
 *  The worker, the build and the test runner all open the repo's own files — a `never touch lib.test.js` that *hid*
 *  the file made `node --test` EPERM on `open()` of it, so the whole suite failed and no task's gate (`node --test
 *  passes`) could ever be met: every task in the repo dead-ended on a contradiction card. So an in-worktree path a
 *  never-rule names joins the jail's write-only `guarded` (readable, never writable), not its hidden `denied`; a
 *  deliberate read of it by the worker is refused by the hook (`compileNever`) only where the rule forbids looking —
 *  `never read`, `never touch` — and let through where it is about changing (`rules.ts matchersOf`), as the incidental
 *  open by a tool it runs always is. Paths outside the worktree — the home's secrets, `/etc/hosts` — stay hidden. */
export const neverGuards = (rules: readonly string[], root = ''): readonly string[] => neverPaths(rules, root).filter((p) => insideWorktree(root, p));
export const neverHides = (rules: readonly string[], root = ''): readonly string[] => neverPaths(rules, root).filter((p) => !insideWorktree(root, p));

/** The live matcher: reads the rules each time, so a rule filed a second ago already binds (E2c). A deny is
 *  counted on the rule's ratchet (M12); a pending `/override` lets this one call through and is spent.
 *
 *  An **ask** reaching here is let through rather than denied, and deliberately: the caller is a hook with no
 *  card to raise, and turning "ask me before you deploy" into a silent refusal would be answering a question
 *  the owner asked to be shown. The gate that *can* ask does — `harness/permissions.ts` reads the judge whole,
 *  and it runs on every call this hook sees. */
export const neverRules =
  (store: Store, taskOf?: () => string | null): Forbid =>
  (tool, input) => {
    // The task the call is for: an override it spent lets its later calls through (`judge.ts spendOverride`).
    const ruling = judgeOf(store, undefined, taskOf?.())({ tool, input });
    return ruling.kind === 'deny' ? ruling.rule : null;
  };

/** Who put briefy in the chair, as whoever obeys it names them: the owner's own words, or `''` for the dial. */
export type Standing = { readonly rule: string };

/** **"never ask me", in force here or not** (P12). It is a rule like any other, so it outranks the mode: with
 *  one kept, nothing in this repo raises a card again — the supervisor answers every row of the escalation
 *  contract itself, and the two floors park instead of asking.
 *
 *  Scope is the row's, not the reader's guess. `never ask me` is global and holds wherever the daemon is;
 *  `never ask me in this repo` was filed against the repo it was written in (`store-memories.ts`), so it binds
 *  there and another repo goes on asking exactly as it did. */
export const neverAskFor = (store: Store, repo: string): Standing | null => {
  const rows = store.byKind('rule', repo);
  if (!rows.ok) return null;
  const hit = rows.value.find((m) => {
    const never = neverAskOf(m.text);
    return never !== null && (never.everywhere || m.repo === repo);
  });
  return hit === undefined ? null : { rule: hit.text };
};

/** The dial as the reason: it is no rule of the owner's, so it names none. */
const THE_DIAL: Standing = { rule: '' };

/** **Nobody is asked here** (the owner, 2026-09-14: "if i am running in fully auto mode why is it asking me"): a kept
 *  `never ask me`, or the dial at full-auto — **as asked for**, so in shadow as much as live. Every asker a task can
 *  reach reads this and nothing else, so no one of them can come to disagree about whether a card may go up (R7).
 *
 *  The rule wins where both hold: it is the owner's own consent, and keeps P12's reading. The dial's consent is
 *  inferred, so it names no rule, and a caller that is stricter under the dial than under the rule reads `''` as the
 *  dial (`permissions.ts`: an outward push the rule lets the supervisor allow, the dial parks). */
export const nobodyAskedFor = (store: Store, repo: string, dial: Profile): Standing | null => neverAskFor(store, repo) ?? (dial === 'full-auto' ? THE_DIAL : null);

/** **The dial moved** (the owner, 2026-09-16, row 11: a plan approved in manual, the dial moved to full-auto, and
 *  "#70 is asking" stayed up — "it should adapt"). `nobodyAskedFor` is read when a card is raised, so a card already
 *  up when the dial reached full-auto was nobody's to answer until its own clock assumed, ten minutes on. Where nobody
 *  is asked now, every card up that full-auto would not have raised comes down (`ask.ts unask`), and whoever raised it
 *  answers as full-auto would have and says so in the digest. One reading decides both — whether a card goes up, and
 *  whether one comes down (R7) — so the two cannot come to disagree about what the dial asks. What the dial may take is
 *  the raiser's to mark (`dialTakes`), because only the raiser knows what full-auto would have done instead. Moving
 *  back down takes nothing back: an answer given is given. */
export const dialMovedTo = (o: { readonly store: Store; readonly repo: string; readonly dial: Profile; readonly asker: Pick<Asker, 'unask'> }): number =>
  nobodyAskedFor(o.store, o.repo, o.dial) === null ? 0 : o.asker.unask();
