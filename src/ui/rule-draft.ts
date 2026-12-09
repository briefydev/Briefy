// **A rule, said before you send it** (task row 93; the owner, 2026-10-07: "how ll user understand that briefy is setting
// rules in the chat"): while the line you type will be kept as a rule, the bar under the composer says so, and where it
// will hold — as shell mode says a `!` line runs on this machine (row 85). ⇥ moves where by writing the words for you —
// "in this project", "in every project", "for the team" — so the words stay the one way a rule says where it holds
// (`core/words.ts whereSaid`), from the phone and from a script as much as from here.
//
// "Is this a rule" is the daemon's own reading, not a second one (R7): the router, the front's re-read of a line it left to
// the model (`own-words.ts asMemory`), and the kind a kept line takes (`keep.ts kindOf`).
import { MEMORY } from '../core/budgets.js';
import type { SettingsView } from '../core/rpc.js';
import { route } from '../core/router.js';
import { whereSaid, type Where } from '../core/words.js';

import { kindOf, memoryLine } from '../memory/keep.js';
import { asMemory } from '../memory/own-words.js';

/** Where a rule said with no place holds: your `new rules apply to …` rule, as the settings view carries it. */
type Fresh = SettingsView['rules']['fresh'];

/** Whether the line typed will be kept as a rule. A line past a rule's length is a paste, and never one (`rules.ts`). */
export const typingRule = (text: string): boolean => {
  if (text.length > MEMORY.ruleChars || text.trim() === '') return false;
  const read = route(text).kind;
  return (read === 'memory' || asMemory(read, text)) && kindOf(text) === 'rule';
};

/** The words each place is written in, at the end of the line — and how the bar names it. */
const WORDS: Readonly<Record<Where, string>> = { here: 'in this project', everywhere: 'in every project', team: 'for the team' };
const NAMED: Readonly<Record<Where, string>> = { here: 'this project', everywhere: 'every project', team: 'the team · .briefy.json' };

/** Where a rule typed will hold: the place its words name, else where your new rules go (`new rules apply to …`). */
const whereOf = (text: string, fresh: Fresh): Where => whereSaid(memoryLine(text)).where ?? fresh;

/** The places ⇥ walks: a line with no place, the other place of yours, then the team's. */
const steps = (fresh: Fresh): readonly (Where | null)[] => [null, fresh === 'here' ? 'everywhere' : 'here', 'team'];

/** The line with its place moved one step on: its words rewritten at its end, or taken off to come back to your own. */
export const nextPlace = (text: string, fresh: Fresh): string => {
  const said = whereSaid(text);
  const walk = steps(fresh);
  const next = walk[(walk.indexOf(said.where) + 1) % walk.length] ?? null;
  return next === null ? said.line : `${said.line} ${WORDS[next]}`;
};

/** The bar's words while a rule is typed: where it will hold, and where ⇥ moves it — in fewer words for a narrow bar. */
export const ruleHint = (text: string, fresh: Fresh): { readonly text: string; readonly short: string } => {
  const where = NAMED[whereOf(text, fresh)];
  return { text: `# rule · ${where} · ⇥ ${NAMED[whereOf(nextPlace(text, fresh), fresh)]}`, short: `# rule · ${where}` };
};
