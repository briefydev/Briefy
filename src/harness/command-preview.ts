import { TERMINAL } from './landing.js'; import { NOT_A_REPO } from './booted.js';
import { keysSaid } from './room-keys.js';
import { everyLease } from '../workers/egress-link.js';
import { compileMemory } from '../memory/compile.js';
import { basename } from 'node:path';
import { commandPreviewParams } from '../core/command-options.js';
import { ok } from '../core/result.js';
import { taskIn, taskRows } from '../memory/store.js';
import { managedExportFiles, managedSection } from '../workers/rules-files.js';
import { replayChoices } from '../browser/replay.js';
import type { Booted } from './booted.js';
import { declaredChecks } from './checks.js'; import { ciChecksBrief } from '../core/ci-checks.js';
import { git } from './results.js';
import { gh } from './gh.js';
import { taking, type Handler } from './taking.js';
import { workerFaces } from '../providers/index.js';
import { titleOf } from '../ui/work-title.js';

type Context = Pick<Booted, 'folder' | 'repo' | 'store' | 'tasks' | 'front'>;
type Preview = { readonly valid: boolean; readonly text: string };
type Values = Readonly<Record<string, string>>;
const good = (text: string): Preview => ({ valid: true, text });
const bad = (text: string): Preview => ({ valid: false, text });
const publish = async (b: Context): Promise<Preview> => {
  const [branch, account, origin] = await Promise.all([git(b.folder, ['branch', '--show-current']), gh(b.folder, ['api', 'user', '--jq', '.login']), git(b.folder, ['config', '--get', 'remote.origin.url'])]);
  if (!account.ok) return bad(`GitHub account: ${account.error}`);
  if (!branch.ok) return bad(branch.error);
  return good(`Folder: ${b.folder}\nBranch: ${branch.value.trim() || 'detached HEAD'}\nGitHub account: ${account.value.trim()}${origin.ok && origin.value.trim() ? `\nAlready published: ${origin.value.trim()}` : ''}`);
};
const cleanup = (b: Context, values: Values): Preview => {
  const t = taskIn(b.store, values['task'] ?? '');
  if (t === undefined) return bad('Choose an existing task.');
  const checkout = t.worktree === null || t.worktree === '' ? 'no checkout' : t.worktree;
  const branch = t.branch === null || t.branch === '' ? 'no branch' : t.branch;
  return good(`Remove checkout: ${checkout}\nDelete branch: ${branch}, here and on origin; git keeps the last commit\nClose its PR, if it has one\nTask #${t.id}: ${titleOf(t.id, b.store)}${t.state !== 'merged' ? '\nBecause this task has not merged, its taught decisions will also be forgotten and earlier decisions restored where available.' : ''}`);
};
const undo = async (b: Context, values: Values): Promise<Preview> => {
  if (!values['task'] || !values['turn']) return bad('Choose the agent and turn to preview its file changes.');
  const diff = await b.tasks.turns(values['task'], values['turn']);
  return diff.ok ? good(diff.value) : bad(diff.error);
};
const allTasks = (b: Context): Preview => {
  const open = taskRows(b.store).filter((t) => !TERMINAL.has(t.state));
  return open.length === 0 ? bad('No open tasks.') : good(`Applies to all ${String(open.length)} open tasks listed below:\n${open.map((t) => `#${t.id} · ${t.repo ?? 'no repo'} · ${t.state} · ${t.brief}`).join('\n')}`);
};
const replay = (b: Context, values: Values): Preview => {
  const url = values['url'] ?? '';
  const choices = replayChoices(b.repo, url);
  if (!choices.ok) return bad(choices.error);
  const rows = choices.value.filter((c) => c.value !== 'all' && (values['recording'] === 'all' || c.value === values['recording']));
  return rows.length === 0 ? bad('Choose an app and an available recording.') : good(`Replay target: ${url || 'the recorded app'}\n${rows.map((r) => `${r.value} · ${r.label} · ${r.description ?? ''}`).join('\n')}`);
};
const previews: Readonly<Record<string, (b: Context, v: Values) => Preview | Promise<Preview>>> = {
  '/publish': publish,
  '/drive revoke': (b, v) => good(keysSaid(everyLease(), taskRows(b.store), { task: v['task'] ?? '', now: Date.now() })),
  '/export': async (b) => b.repo === '' ? bad(NOT_A_REPO) : good(`Write managed rules into:\n${(await managedExportFiles(b.folder)).join('\n')}\nExisting hand-written sections stay. The generated editor rule file is replaced.\n\nManaged section to write:\n${managedSection(compileMemory(b.store, b.repo), basename(b.folder))}`),
  '/drop': cleanup,
  '/undo': undo,
  '/checks write': async (b) => good(`File a task for your agent:\n${ciChecksBrief((await declaredChecks(b.folder, 'HEAD')).note)}`),
  '/pause all': allTasks,
  '/kill all': allTasks,
  '/replay': replay,
  // One worker model signed in races two tries on it (`race.ts runnersOf`): said here, where the spend is agreed to.
  '/race': (b) => good(`${b.tasks.adapters().length === 1 ? 'One worker model is signed in, so this runs two tries on it, and each spends usage:' : 'Participants use these configured worker routes:'}\n${b.tasks.adapters().map((id) => { const face = workerFaces().find((f) => f.id === id); return `${face?.name ?? id} · ${face?.paid ?? 'billing not reported'}`; }).join('\n')}`),
};

export const commandPreviewHandlers = (b: Context): readonly (readonly [string, Handler])[] => [
  ['command.preview', taking(commandPreviewParams, 'command.preview needs {name, values}', async (p) => ok(await previews[p.name]?.(b, p.values)))],
];
