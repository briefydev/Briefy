// The `repo` group of the command table (`core/commands.ts`): the commands that answer about the developer's own
// checkout rather than about a task, a model or memory. They live apart from `front-commands.ts` because that
// file is at its line cap and this group is the one still growing — `/init` joins it (§27.1 row 1.33, R6).
import { configureNative } from '../providers/native-control.js';
import type { Answer } from './front-commands.js';
import { basename } from 'node:path';
import { homedir } from 'node:os';
import { compileMemory } from '../memory/compile.js';
import { exportManagedSection } from '../workers/rules-files.js';
import { auditRepo } from './audit.js';
import { showFile } from './show-file.js';
import { declaredChecks } from './checks.js';
import { repoLines, repoState } from '../core/repo-state.js';
import { archiveRepo, ARCHIVE, REMOVE, removeRepo, type LeaveAsk } from './repo-leave.js';
import type { GoneRepo } from './repo-rows.js';
import { err, valuesOf } from '../core/result.js'; import { plural } from '../core/words.js';
import { localDay } from '../core/time.js';
import type { Front, FrontOptions } from './front.js'; import { ciChecksBrief } from '../core/ci-checks.js'; import { ASKED_CHECKS, KEPT_NO, NO_KEPT_SAID } from '../core/declared-keep.js'; import { git } from './landed.js';
import { settled } from './offer-init.js'; import { NOT_A_REPO } from './booted.js';

/** The same shape `front-commands.ts` stores in its table; `front` is unused by this group and stays for it. */
export type RepoCommand = (o: FrontOptions, rest: readonly string[], front?: Pick<Front, 'file'>) => Promise<Answer> | Answer;

/** What `/repo` reads off its front. The two words that make a project leave are answered **here** and not in
 *  the client's own `/repo <name>` (`engine/switch.ts`), because the config, the store and briefy's own home are
 *  the daemon's — and so they reach the relay and the phone, which have no client to intercept them. */
type RepoAsk = Pick<FrontOptions, 'cwd' | 'elsewhere'> & Partial<Pick<LeaveAsk, 'asker' | 'bus' | 'home' | 'worktrees'>>;

/** A gone repo, as one line of `/repo`: what it was, where it was, what it still holds, and the one thing that
 *  ends it. The handle is the **path** where two gone repos share a name, because the name would not name one. */
const goneLine = (g: GoneRepo, all: readonly GoneRepo[]): string => {
  if (g.aside !== null) return `  ${g.aside.label} · the earlier project at ${g.parent}/${g.name}, replaced on ${localDay(g.aside.replaced)} · ${plural(g.tasks, 'task')} and ${plural(g.aside.facts, 'note')} kept · /repo ${ARCHIVE} ${g.repo} hides this line (nothing is deleted)`;
  const handle = all.filter((other) => other.name === g.name && other.aside === null).length > 1 ? g.repo : g.name;
  return `  ${g.name} · gone from ${g.parent} · ${plural(g.tasks, 'task')} in history · /repo ${ARCHIVE} ${handle} removes the row`;
};

/** Your own checkout, then — under its own heading, and only when there is one — the repos whose folder is no
 *  longer there. They stopped being sidebar rows in §P4, and this is where they went: a row is a place you can
 *  go, and a list is where you read about a place that is not there any more. */
const listRepo = async (o: RepoAsk): Promise<string> => {
  const state = await repoState(o.cwd);
  if (!state.ok) return state.error;
  const rows = valuesOf(o.elsewhere.gone());
  return [...repoLines(state.value), ...(rows.length === 0 ? [] : ['gone', ...rows.map((g) => goneLine(g, rows))])].join('\n');
};

/** The half of the front `repo-leave.ts` needs, which a caller that only lists repos does not have to give. A
 *  `/repo archive` typed at a front with no asker is a bug, not a state to design for — it is refused in one
 *  sentence rather than silently doing half of it. */
const leaving = (o: RepoAsk): LeaveAsk | null =>
  o.asker === undefined || o.bus === undefined ? null : { elsewhere: o.elsewhere, asker: o.asker, bus: o.bus, home: o.home ?? homedir(), ...(o.worktrees === undefined ? {} : { worktrees: o.worktrees }) };

/** `/repo`, and the two words that make a project leave under it (E7). */
export const repoCommand = (o: RepoAsk, rest: readonly string[]): Promise<string> => {
  const word = rest[0];
  if (word !== ARCHIVE && word !== REMOVE) return listRepo(o);
  const ask = leaving(o);
  if (ask === null) return Promise.resolve(`/repo ${word} needs the daemon — run it from a session attached to briefy`);
  const target = rest.slice(1).join(' ').trim();
  return word === ARCHIVE ? archiveRepo(ask, target) : removeRepo(ask, target);
};

export const REPO_COMMANDS: Readonly<Record<string, RepoCommand>> = {
  '/codex-login': (_o, rest) => configureNative(rest),
  // Declining the offer used to be final: the note said "run briefy again", and nothing in the session could
  // take it back. This is the way back, and it reaches the relay and the phone because it is a command.
  '/init': async (o) => {
    const done = await settled(o.offer, o.cwd, { why: 'git' });
    if (!done.ok) return done.error;
    return done.value === '' ? 'this folder is already a repo — tasks can run here' : done.value;
  },
  '/repo': (o, rest) => repoCommand(o, rest),
  // Typed, off the menu. **Not the same file the worker gets**: `writeRulesFiles` writes the rules into the
  // worker's own worktree at spawn, and this writes the *developer's* AGENTS.md in their own checkout, so their
  // own tools read the same rules. Nothing else does the second, which is why the cut left it standing.
  '/export': async (o) => {
    const written = o.repo === '' ? err(new Error(NOT_A_REPO)) : await exportManagedSection(compileMemory(o.store, o.repo), o.repo, basename(o.repo));
    return written.ok ? `rules exported to ${written.value.join(', ')}` : written.error.message;
  },
  '/checks': async (o, rest, front) => {
    // `write` is `ci`'s other name: Briefy never writes a check it guessed — your agent declares them, and the task's gate runs each.
    if ((rest[0] === 'ci' || rest[0] === 'write') && front !== undefined) return front.file(ciChecksBrief((await declaredChecks(o.cwd, 'HEAD')).note), { origin: { kind: 'command', ref: o.setHere === true ? ASKED_CHECKS : '' } });
    // Every note already names where it came from — the declaration, or that there is none — so a `source:` label in
    // front of it only stuttered (R27).
    const declared = await declaredChecks(o.cwd, 'HEAD'), no = declared.checks.length === 0 && (await git(o.cwd, ['rev-parse', '-q', '--verify', KEPT_NO])).ok;
    return `${declared.note}${no ? ` · ${NO_KEPT_SAID}` : ''}`;
  },
  // Security scanning, on demand and nothing bundled: the manager the repo already uses reads its own lockfile
  // (`audit.ts`). A code-level security finding a review makes is held to the proof gate instead (`prove.ts`).
  '/audit': (o) => auditRepo(o.cwd),
  // A file shown on the person's own screen (`show-file.ts`): the chat's shell is jailed away from every app, so this is
  // the one way it has, and the same way a typed line has.
  '/show': (o, rest) => showFile(o.cwd, rest.join(' ')),
};
