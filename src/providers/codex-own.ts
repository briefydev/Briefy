// **The chat's model in Codex's own harness** (task row 99): its own shell, its own file edits and the web, as its maker
// runs them — every feature but those off (`codex-thread.ts`), a read-only sandbox, and no approvals at all, so it
// could look at nothing but what Briefy's tools handed it. The chat's thread now writes in its folder (`workspace-write`)
// and asks of every call (`untrusted`); each ask is answered here, on Briefy's dial (`harness/own-door.ts`).
//
// Measured on codex 0.160 (2026-10-08): under `untrusted` every command asks, `ls` and `cat` too, labelled by the CLI's
// own reading of it (read, list, search, or unknown); a file change starts its item, with its paths, before it asks, and
// is written only once accepted. So a command made only of reads runs silently, a plain git read too (`tools/own.ts`),
// the never-rules bind on every call, and a file is kept as it was before the change is let through.
//
// What stays off: what acts where no ask reaches (apps and plugins, whose tools ask nothing of the client), the CLI's
// own agents, browser, computer use, pictures and goals, its auto-reviewer (it would answer asks in Briefy's place), its
// hooks, and anything a newer CLI adds until it is read here (R23).
import { isObject } from '../core/schema.js';
import type { Answerer, Notice } from './codex-app.js';
import { actionsOf, commandOf, deltaOf, list, onlyReads, pathOfAction, pathsOf } from './command-actions.js';
import { shownPath, type OwnCall, type OwnDoor } from './types.js';

/** The features the chat's thread keeps on: its own tools, and the host its code mode runs them in. */
export const KEPT_ON: ReadonlySet<string> = new Set(['code_mode_host', 'shell_tool', 'unified_exec', 'unified_exec_tty', 'shell_snapshot', 'skill_search']);

/** What the thread is told of the harness it runs in, beside Briefy's own tools. */
export const HARNESS_SAID = 'You are Briefy, running inside Codex and using its tools for reads, searches, file edits and the web. Its file edits change files here, as the dial allows. Use your shell tool for other commands; the shell Codex gives you can only run reads. Where the words below name read_file, search or list_files, use that shell for reads. Never start agents of your own.';

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The calls a command is decided as: each read the CLI found in it where that is all it does, else the command. */
const callsOf = (p: Readonly<Record<string, unknown>>): readonly OwnCall[] => {
  const actions = actionsOf(p);
  return onlyReads(actions) ? actions.map((a): OwnCall => ({ kind: 'read', path: pathOfAction(a) || '.' })) : [{ kind: 'shell', command: commandOf(p) }];
};

/** Each call put to the never-rules and then the dial, in order, each by the id its row is drawn under (task row 100: its
 *  card names it); the first no is the answer. */
const allowed = async (own: OwnDoor, ruled: readonly (readonly [string, unknown])[], calls: readonly (readonly [OwnCall, string])[]): Promise<boolean> => {
  for (const [tool, input] of ruled) if ((await own.forbid(tool, input)) !== null) return false;
  for (const [call, id] of calls) if ((await own.permit(call, undefined, id)) !== null) return false;
  return true;
};

type Item = Readonly<Record<string, unknown>>;
/** Whether the item failed: anything but completed — declined, failed, stopped. */
const failedOf = (item: Item): boolean => item['status'] !== 'completed';

/** What each kind of item the CLI runs puts in the chat pane, at its start and at its end. */
const SHOWN: Readonly<Record<string, (own: OwnDoor, item: Item, o: { readonly done: boolean; readonly changes: Map<string, readonly string[]>; readonly cwd: string }) => void>> = {
  commandExecution: (own, item, { done }) => {
    const id = text(item['id']);
    if (!done) own.seen(id, { kind: 'shell', command: commandOf(item) }, { name: 'shell', input: { command: commandOf(item) } });
    else own.said(id, text(item['aggregatedOutput']), failedOf(item) || (typeof item['exitCode'] === 'number' && item['exitCode'] !== 0));
  },
  // Each file of a change is a row of its own, kept as it was before the change is let through.
  fileChange: (own, item, { done, changes, cwd }) => {
    const id = text(item['id']);
    const paths = pathsOf(item);
    if (done) changes.delete(id);
    else changes.set(id, [...paths, ...list(item['changes']).flatMap((c) => isObject(c['kind']) && typeof c['kind']['move_path'] === 'string' ? [c['kind']['move_path']] : [])]);
    paths.forEach((path, i) => {
      if (done) own.said(`${id}:${String(i)}`, failedOf(item) ? item['status'] : deltaOf(list(item['changes'])[i]), failedOf(item));
      else own.seen(`${id}:${String(i)}`, { kind: 'edit', path }, { name: 'edit', input: { path: shownPath(cwd, path) } });
    });
  },
  // Its query is known only once it is done.
  webSearch: (own, item, { done }) => {
    if (!done) return;
    own.seen(text(item['id']), { kind: 'other', name: 'web', input: {} }, { name: 'web', input: { query: text(item['query']) } });
    own.said(text(item['id']), text(item['query']), false);
  },
};

/** The chat's thread, in its own harness: what answers its asks, and what reads its notices into the chat pane. */
export type CodexHarness = { readonly answer: Answerer; readonly observe: (n: Notice) => void };

export const codexHarness = (own: OwnDoor, cwd: string): CodexHarness => {
  /** Each file change's paths, by its item, from its start until its ask is answered. */
  const changes = new Map<string, readonly string[]>();
  const decide = async (method: string, p: Readonly<Record<string, unknown>>): Promise<boolean> => {
    const item = text(p['itemId']);
    if (method === 'item/commandExecution/requestApproval') {
      if (p['kind'] !== undefined && p['kind'] !== 'command') return own.permit({ kind: 'other', name: 'stdin', input: { command: commandOf(p) } }, undefined, item).then((r) => r === null);
      return allowed(own, [['Bash', { command: commandOf(p) }]], callsOf(p).map((call) => [call, item] as const));
    }
    const paths = changes.get(item) ?? [];
    if (paths.length === 0) return false;
    return allowed(own, paths.map((path) => ['Edit', { file_path: path }] as const), paths.map((path, i) => [{ kind: 'edit', path }, `${item}:${String(i)}`] as const));
  };
  return {
    answer: async (method, p) => {
      if (method !== 'item/commandExecution/requestApproval' && method !== 'item/fileChange/requestApproval') return null;
      return { decision: (await decide(method, p)) ? 'accept' : 'decline' };
    },
    observe: (n) => {
      const item = n.params['item'];
      if (!isObject(item) || (n.method !== 'item/started' && n.method !== 'item/completed')) return;
      SHOWN[text(item['type'])]?.(own, item, { done: n.method === 'item/completed', changes, cwd });
    },
  };
};
