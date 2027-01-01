// The model's own calls as the dial reads them (task row 99; its commands: `own-shell.test.ts`): an edit inside the
// folder is a write the dial decides, one outside it or in git's own store is a card on every dial, a read is silent
// but a secret store's is a card, and any other tool is a card with its name.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { paths } from '../core/paths.js';
import type { Profile } from '../core/profile.js';
import { askingPermits, PLANNED } from '../harness/dispatch.js';
import { createOwnDoor } from '../harness/own-door.js';
import { gitIn } from '../workers/fixture.js';
import * as folders from '../workers/named-folders.js';
import { CONFIG_DIR, FOLDER_SERVERS, FOLDER_SETTINGS } from '../workers/own-config.js';
import { codexFolders } from './held-places.js';
import { editFile } from './edit_file.js';
import { watchedCtx } from './fixture.js';
import type { FileDoing } from '../providers/types.js';
import { shownOn, type ToolContext } from './types.js';
import { askedBy, inFolder, ownTool } from './own.js';

/** The chat's own Edit of a file in a checkout, through the real door and the real dial, on `profile`: what the door
 *  said, the cards it raised, and the edits it kept for `^Z`. The card is answered yes. */
const editIn = async (profile: Profile): Promise<{ readonly said: string | null; readonly asks: number; readonly edited: number; readonly file: string }> => {
  const { dir, ctx, events } = watchedCtx(`own-edit-${profile}`);
  mkdirSync(join(dir, '.git'));
  const path = join(dir, 'README.md');
  writeFileSync(path, 'Instal deps\n');
  let asks = 0;
  const turn = { ...ctx, tasks: { ...ctx.tasks, profile: () => profile }, ask: () => { asks += 1; return Promise.resolve('y'); } };
  const door = createOwnDoor({ permits: askingPermits, context: () => turn });
  const call = { kind: 'edit', path } as const;
  const said = await door.permit(call);
  if (said === null) {
    door.seen('u1', call, { name: 'edit', input: { path: 'README.md' } });
    writeFileSync(path, 'Install deps\n');
    door.said('u1', 'done', false);
  }
  return { said, asks, edited: events.filter((e) => e.type === 'chat.edited').length, file: readFileSync(path, 'utf8') };
};

describe('ownTool', () => {
  // The chat's own card says its call plainly from the call's data: the kind, the place by the folder the call is made in,
  // and that it runs as you only where the turn does; the CLI's words ride beside it, and a call of another kind says none.
  it('gives a file call its plain line, and the card its words with what the CLI says', async () => {
    const said = { by: 'Kestrel CLI', text: 'Point the host at the test server' };
    const outside = (await ownTool({ kind: 'edit', path: '/etc/hosts' }, '/repo')).tool, inWorktree = (await ownTool({ kind: 'read', path: '/wt/a.ts', from: '/wt' }, '/repo')).tool;
    expect([outside.plainFor?.(false), outside.plainFor?.(true), inWorktree.plainFor?.(false)]).toEqual(['Change a file OUTSIDE the project folder', 'Change a file OUTSIDE the project folder, as you, with no sandbox', 'Read a file inside the project folder']);
    const card = askedBy(outside, { reason: '', person: false, said }, null, { asYou: true });
    expect(shownOn(card, {})).toMatchObject([{ cardWords: { plain: 'Change a file OUTSIDE the project folder, as you, with no sandbox', said } }]);
    const other = (await ownTool({ kind: 'other', name: 'mcp__docs__create', input: {} }, '/repo')).tool;
    expect([other.plainFor, askedBy(other, { reason: '', person: false }, null).cardWords]).toEqual([undefined, undefined]);
  });

  it('reads an edit in the folder as a write, and one outside it or in .git as outward', async () => {
    expect(await ownTool({ kind: 'edit', path: '/repo/README.md' }, '/repo')).toMatchObject({ tool: { permission: 'write' }, input: { path: 'README.md' } });
    expect(await ownTool({ kind: 'edit', path: 'src/a.ts' }, '/repo')).toMatchObject({ tool: { permission: 'write' }, input: { path: 'src/a.ts' } });
    expect(await ownTool({ kind: 'edit', path: '/etc/hosts' }, '/repo')).toMatchObject({ tool: { permission: 'outward' }, input: { path: '/etc/hosts' } });
    expect((await ownTool({ kind: 'edit', path: '../other/x.ts' }, '/repo')).tool.permission).toBe('outward');
    expect((await ownTool({ kind: 'edit', path: '.git/config' }, '/repo')).tool.permission).toBe('outward');
    const { tool, input } = await ownTool({ kind: 'edit', path: '/repo/README.md' }, '/repo');
    expect(tool.askedOf?.(input)).toBe('change README.md?');
    expect(tool.shownOf?.(input)).toBeUndefined();
  });

  // The walk, 2026-12-08: manual mode asked "change public/index.html?" and showed no line of the change.
  it('shows on its card the change its harness gave the call, inside the folder and outside it', async () => {
    const change = { file_path: '/repo/README.md', old_string: 'a', new_string: 'b' };
    const inside = await ownTool({ kind: 'edit', path: '/repo/README.md', change }, '/repo');
    expect(inside.tool.shownOf?.(inside.input)).toEqual(change);
    const outside = await ownTool({ kind: 'edit', path: '/etc/hosts', change }, '/repo');
    expect(outside.tool.shownOf?.(outside.input)).toEqual(change);
    expect(outside.tool.askedOf?.(outside.input)).toBe('change /etc/hosts, outside this folder?');
  });

  it.each<{ readonly does: FileDoing; readonly path: string; readonly says: string }>([
    { does: 'delete', path: '/repo/src/a.ts', says: 'delete src/a.ts?' },
    { does: 'delete', path: '/etc/hosts', says: 'delete /etc/hosts, outside this folder?' },
    { does: { move: '/repo/a.ts', to: '/repo/src/b.ts' }, path: '/repo/a.ts', says: 'move a.ts to src/b.ts?' },
    { does: { move: '/repo/a.ts', to: '/etc/b.ts' }, path: '/etc/b.ts', says: 'move a.ts to /etc/b.ts, outside this folder?' },
    { does: { move: '/repo/a.ts', to: '/repo/b.ts', changed: true }, path: '/repo/a.ts', says: 'change a.ts and move it to b.ts?' },
    { does: { move: '/repo/a.ts' }, path: '/repo/a.ts', says: 'move a.ts?' },
  ])('says on its card what the call does to the file, asks as for a change of it, and offers no always: $says', async ({ does, path, says }) => {
    const call = { kind: 'edit', path } as const, { tool, input, covers } = await ownTool({ ...call, does }, '/repo'), change = await ownTool(call, '/repo');
    expect(await tool.askedOf?.(input)).toBe(says);
    // The same tool as a change of the file, but for its plain line, which each call makes for its own path.
    const { plainFor: line, ...rest } = tool, { plainFor: changeLine, ...same } = change.tool;
    expect(rest).toEqual(same);
    expect([line?.(true), line?.(false)]).toEqual([changeLine?.(true), changeLine?.(false)]);
    expect(line?.(false)).toEqual(expect.any(String));
    expect(await tool.permissionOf(input, { cwd: '/repo' })).toBe(await change.tool.permissionOf(change.input, { cwd: '/repo' }));
    expect(covers).toBeNull();
  });

  it('reads silently, but a secret store is a card on every dial', async () => {
    expect((await ownTool({ kind: 'read', path: '/repo/a.ts' }, '/repo')).tool.permission).toBe('read');
    const secret = await ownTool({ kind: 'read', path: join(homedir(), '.ssh', 'id_rsa') }, '/repo');
    expect(secret.tool.permission).toBe('outward');
    expect(secret.tool.askedOf?.(secret.input)).toBe(`read ${join(homedir(), '.ssh', 'id_rsa')}? It holds secrets.`);
  });

  it('reads a dot folder the user named silently, but a key in it is a card, and so is a change there', async () => {
    const named = vi.spyOn(folders, 'namedFolders').mockReturnValue([join(homedir(), '.kit')]);
    try {
      const asked = async (call: Parameters<typeof ownTool>[0]): Promise<string> => (await ownTool(call, '/repo')).tool.permission;
      expect([await asked({ kind: 'read', path: join(homedir(), '.kit', 'data') }), await asked({ kind: 'read', path: join(homedir(), '.kit', 'id_rsa') }), await asked({ kind: 'read', path: join(homedir(), '.kits', 'data') })]).toEqual(['read', 'outward', 'outward']);
      const change = await ownTool({ kind: 'edit', path: join(homedir(), '.kit', 'data') }, '/repo');
      expect(await change.tool.permissionOf(change.input)).toBe('outward');
    } finally { named.mockRestore(); }
  });

  it('cards any other tool with its name and what it was given', async () => {
    const { tool, input } = await ownTool({ kind: 'other', name: 'mcp__docs__create', input: { title: 'plan' } }, '/repo');
    expect(tool.permission).toBe('outward');
    expect(tool.askedOf?.(input)).toBe('use mcp__docs__create — title: plan?');
    expect(tool.askedOf?.({ name: 'SendMessage', input: 'x'.repeat(170) })).toBe(`use SendMessage — ${'x'.repeat(160)}… (10 more characters)?`);
    // One name is one tool only where a server's name is in it: a harness's own call by a loose name offers no "always".
    expect([tool.alwaysOf?.(input), tool.alwaysOf?.({ name: 'stdin', input: {} })]).toEqual(['mcp__docs__create', null]);
    expect(tool.alwaysSaid).toBe('always, for every call of this tool');
  });
});

// The chat makes a small change itself: an edit in a checkout is a write the dial decides, kept as it was for `^Z`.
describe('the chat’s own edit in a checkout', () => {
  it('runs with no card at auto-edits and keeps one copy for ^Z', async () => {
    expect(await editIn('auto-edits')).toEqual({ said: null, asks: 0, edited: 1, file: 'Install deps\n' });
  });

  it('hands the card it asks at manual the change to show, and nothing where the call carries none', async () => {
    const { dir, ctx } = watchedCtx('own-edit-shown');
    mkdirSync(join(dir, '.git'));
    const change = { file_path: join(dir, 'README.md'), old_string: 'Instal', new_string: 'Install' };
    writeFileSync(change.file_path, 'Instal deps\n');
    const shown: unknown[] = [];
    const ask = (...card: Parameters<ToolContext['ask']>): Promise<string> => { shown.push(card[2]?.input); return Promise.resolve('n'); };
    const door = createOwnDoor({ permits: askingPermits, context: () => ({ ...ctx, tasks: { ...ctx.tasks, profile: () => 'manual' as const }, ask }) });
    expect(await door.permit({ kind: 'edit', path: change.file_path, change })).toBe('denied by user: edit');
    expect(await door.permit({ kind: 'edit', path: change.file_path })).toBe('denied by user: edit');
    expect(shown).toEqual([change, undefined]);
  });

  it('asks one card at manual, and is refused at plan with nothing changed', async () => {
    expect(await editIn('manual')).toEqual({ said: null, asks: 1, edited: 1, file: 'Install deps\n' });
    expect(await editIn('plan')).toEqual({ said: PLANNED, asks: 0, edited: 0, file: 'Instal deps\n' });
  });

  it('at plan refuses an edit outside the folder too, and the card for a command names plan mode over the whole command', async () => {
    const { ctx } = watchedCtx('own-plan-dial');
    const cards: string[] = [];
    const turn: ToolContext = { ...ctx, tasks: { ...ctx.tasks, profile: () => 'plan' }, ask: (text) => { cards.push(text); return Promise.resolve('n'); } };
    const door = createOwnDoor({ permits: askingPermits, context: () => turn });
    const elsewhere = { kind: 'edit', path: '/etc/hosts' } as const;
    expect(await door.permit(elsewhere)).toBe(PLANNED);
    expect(await door.permit({ kind: 'shell', command: 'node change.js' })).toBe('denied by user: shell');
    expect(await door.permit({ kind: 'shell', command: 'cat README.md' })).toBeNull();
    expect(cards).toEqual(['Plan mode is on, so nothing changes unless you say yes here.\nrun “node change.js”?']);
  });
});

// The review of #562: started in ~, a Write to a login key, a shell start-up file, a LaunchAgent or Briefy's own home
// raised no card. A free edit is a project folder's only, by real paths, and never a secret.
describe('the edits the dial lets through unasked', () => {
  /** One door at auto-edits started in `cwd`, and how many cards it has raised, each answered no. */
  const doorIn = (cwd: string): { readonly door: ReturnType<typeof createOwnDoor>; readonly cards: () => number } => {
    const { ctx } = watchedCtx('own-home');
    let n = 0;
    const turn = { ...ctx, cwd, tasks: { ...ctx.tasks, profile: (): Profile => 'auto-edits' }, ask: () => { n += 1; return Promise.resolve('n'); } };
    return { door: createOwnDoor({ permits: askingPermits, context: () => turn }), cards: () => n };
  };
  const asks = async (cwd: string, path: string): Promise<number> => {
    const { door, cards } = doorIn(cwd);
    await door.permit({ kind: 'edit', path });
    return cards();
  };

  it('asks one card at auto-edits for each of home’s keys, start-up files, LaunchAgents and Briefy’s home, started in ~', async () => {
    const home = homedir();
    const counts = await Promise.all(['.ssh/authorized_keys', '.zshenv', 'Library/LaunchAgents/x.plist', '.briefy/config.json', join(paths.home, 'config.json')].map((p) => asks(home, p)));
    expect(counts).toEqual([1, 1, 1, 1, 1]);
  });

  it('reads a git store at any depth, and a link that leads out of the folder, as outside: one card at auto-edits', async () => {
    expect((await ownTool({ kind: 'edit', path: 'sub/.git/config' }, '/repo')).tool.permission).toBe('outward');
    const dir = mkdtempSync(join(tmpdir(), 'own-link-'));
    symlinkSync('/etc', join(dir, 'link'));
    expect((await ownTool({ kind: 'edit', path: 'link/hosts' }, dir)).tool.permission).toBe('outward');
    expect(await asks(dir, 'link/hosts')).toBe(1);
    expect(await asks(dir, 'notes.md')).toBe(0);
  });

  // A new file outside the folder loses nothing, so the dial decides it; one there keeps its card.
  it('decides a new file in the home by the dial, and keeps the card for one that is there or guarded', async () => {
    const at = async (path: string) => { const { tool, input } = await ownTool({ kind: 'edit', path }, '/repo'); return tool.permissionOf(input); };
    expect(await at(join(homedir(), `own-new-${String(process.pid)}.md`))).toBe('write');
    expect(await at(homedir())).toBe('outward');
    expect(await at(join(homedir(), `.own-new-${String(process.pid)}`))).toBe('outward');
    expect(await at('/repo/.git/hooks/new')).toBe('outward');
  });

  // A helper written to a scratch folder under /private/tmp asks nothing, as a plain agent CLI writes its helpers there
  // unasked.
  it('lets the chat write in a temp folder, one it makes or one that is there, and asks for a file of yours', async () => {
    const { door, cards } = doorIn(mkdtempSync(join(tmpdir(), 'own-project-')));
    const scratch = join(tmpdir(), `own-scratch-${String(process.pid)}-${String(Date.now())}`);
    expect(await door.permit({ kind: 'edit', path: join(scratch, 'md2pdf.py') })).toBeNull();
    mkdirSync(scratch);
    expect(await door.permit({ kind: 'edit', path: join(scratch, 'style.css') })).toBeNull();
    expect(cards()).toBe(0);
    expect(await door.permit({ kind: 'edit', path: join(mkdtempSync(join(tmpdir(), 'own-other-')), 'x.py') })).toBeNull();
    expect(cards()).toBe(0);
    await door.permit({ kind: 'edit', path: '/etc/hosts' });
    expect(cards()).toBe(1);
  });
});

// The chat's file tools run outside its sandbox: a write to what the sandbox keeps from a line — the CLI's settings and
// servers, a git include or hooks folder in the work tree — took no card at auto-edits or full-auto.
describe('an edit of a place in the folder that runs as the person', () => {
  /** A repo whose git runs hooks from `.githooks` and includes `shared.gitconfig`, both in the work tree, and the chat in `sub`. */
  const heldRepo = (): string => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'own-held-')));
    gitIn(dir, ['init', '-q']);
    gitIn(dir, ['config', 'core.hooksPath', '.githooks']);
    gitIn(dir, ['config', 'include.path', '../shared.gitconfig']);
    mkdirSync(join(dir, 'sub'));
    return join(dir, 'sub');
  };
  const CODEX_CONFIG = join('.codex', 'config.toml');
  const HELD = [...FOLDER_SETTINGS, FOLDER_SERVERS, join(CONFIG_DIR, 'hooks', 'start.sh'), CODEX_CONFIG, ...[...FOLDER_SETTINGS, FOLDER_SERVERS, CODEX_CONFIG, '.githooks/pre-commit', 'shared.gitconfig'].map((p) => join('..', p))];
  /** The same places, none there yet, in capitals: a case-blind disk opens each by the name the CLI and git read, a
   *  disk that tells case apart makes another file. */
  const RESPELLED = [FOLDER_SERVERS, ...FOLDER_SETTINGS, join(CONFIG_DIR, 'hooks', 'start.sh'), CODEX_CONFIG, ...[FOLDER_SERVERS, CODEX_CONFIG, '.githooks/pre-commit', 'shared.gitconfig'].map((p) => join('..', p))].map((p) => p.toUpperCase());
  /** Whether the temp folder's disk opens a file by its name in capitals. */
  const caseBlind = (): boolean => {
    const dir = mkdtempSync(join(tmpdir(), 'own-case-'));
    writeFileSync(join(dir, 'probe'), '');
    return existsSync(join(dir, 'PROBE'));
  };
  /** The cards each edit raises on `profile` from the chat's folder, each answered no: the model's own Edit, and `edit_file`. */
  const cards = async (profile: Profile, paths: readonly string[]): Promise<{ readonly own: readonly number[]; readonly editFile: readonly number[] }> => {
    const cwd = heldRepo();
    const { ctx } = watchedCtx('own-held');
    let n = 0;
    const turn = { ...ctx, cwd, tasks: { ...ctx.tasks, profile: () => profile }, ask: () => { n += 1; return Promise.resolve('n'); } };
    const counted = async (act: () => Promise<unknown>): Promise<number> => { const was = n; await act(); return n - was; };
    const door = createOwnDoor({ permits: askingPermits, context: () => turn });
    const own: number[] = [], viaTool: number[] = [];
    for (const path of paths) {
      own.push(await counted(() => door.permit({ kind: 'edit', path })));
      viaTool.push(await counted(() => askingPermits(editFile, { path, old: '', new: '{}' }, turn)));
    }
    return { own, editFile: viaTool };
  };

  it('asks one card for each at auto-edits and at full-auto, from the folder and the repo’s root, in any case the disk opens it by, and none for a file of the project', async () => {
    for (const profile of ['auto-edits', 'full-auto'] as const) {
      const said = await cards(profile, [...HELD, ...RESPELLED, 'notes.md']);
      // Where the disk tells case apart, a respelled name is another file: the model's own edit of one past the folder
      // is in the temp folder, the chat's scratch, so no card; `edit_file` there is a write ^Z cannot take back, so the
      // dial's card at auto-edits and none at full-auto.
      const want = (outside: number): number[] => [...HELD.map(() => 1), ...RESPELLED.map((p) => (caseBlind() ? 1 : p.startsWith('..') ? outside : 0)), 0];
      expect({ profile, ...said }).toEqual({ profile, own: want(0), editFile: want(profile === 'auto-edits' ? 1 : 0) });
    }
  });

  it('holds the settings folder Codex reads in each folder down to the chat’s, and none the chat’s folder lies in', () => {
    expect(codexFolders('/r/a/b', '/r')).toEqual(['/r/a/b/.codex', '/r/a/.codex', '/r/.codex']);
    expect(codexFolders('/h/.codex/worktrees/x')).toEqual(['/h/.codex/worktrees/x/.codex', '/h/.codex/worktrees/.codex', '/h/.codex/.codex', '/.codex']);
  });

  it('reads a git store made below the folder in capitals as git’s where the disk is case-blind', async () => {
    const cwd = heldRepo();
    expect(await Promise.all([inFolder(cwd, '.git/config'), inFolder(cwd, '.GIT/config'), inFolder(cwd, 'GIT/config')])).toEqual([false, !caseBlind(), true]);
  });
});

// The review of #562: a `briefy say` script or an agent's line gains none of the reach the dial gives the person's own.
describe('an edit on a line the person did not type', () => {
  it('asks one card at auto-edits for a briefy say line, an agent line and a phone line', async () => {
    const asked = await Promise.all([{ turnFrom: 'briefy say' }, { turnFrom: 'an agent' }, { turnDoor: 'remote' as const }].map(async (from) => {
      const { dir, ctx } = watchedCtx('own-from');
      let n = 0;
      const turn = { ...ctx, ...from, tasks: { ...ctx.tasks, profile: (): Profile => 'auto-edits' }, ask: () => { n += 1; return Promise.resolve('n'); } };
      await createOwnDoor({ permits: askingPermits, context: () => turn }).permit({ kind: 'edit', path: join(dir, 'notes.md') });
      return n;
    }));
    expect(asked).toEqual([1, 1, 1]);
  });
});
