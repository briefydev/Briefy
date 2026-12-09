// The model's own calls as the dial reads them (task row 99): a command is the shell tool's card, an edit inside the
// folder is a write the dial decides, one outside it or in git's own store is a card on every dial, a read is silent
// but a secret store's is a card, and any other tool is a card with its name.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { paths } from '../core/paths.js';
import type { Profile } from '../core/profile.js';
import { askingPermits, PLANNED } from '../harness/dispatch.js';
import { createOwnDoor } from '../harness/own-door.js';
import { watchedCtx } from './fixture.js';
import type { ToolContext } from './types.js';
import { OWN_GIT, ownRefusal, ownTool } from './own.js';
import { tempDir, tempRepo } from '../workers/fixture.js';
import { submoduled } from '../workers/submodule-fixture.js';
import { NOT_SESSIONS } from '../harness/git-shut.js';
import { shellCheckout } from '../harness/shell-checkout.js';
import { writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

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
  it('reads a command as the shell tool, an edit in the folder as a write, and one outside it or in .git as outward', () => {
    expect(ownTool({ kind: 'shell', command: 'touch made.txt' }, '/repo')).toMatchObject({ tool: { name: 'shell', permission: 'outward' }, input: { command: 'touch made.txt' } });
    expect(ownTool({ kind: 'edit', path: '/repo/README.md' }, '/repo')).toMatchObject({ tool: { permission: 'write' }, input: { path: 'README.md' } });
    expect(ownTool({ kind: 'edit', path: 'src/a.ts' }, '/repo')).toMatchObject({ tool: { permission: 'write' }, input: { path: 'src/a.ts' } });
    expect(ownTool({ kind: 'edit', path: '/etc/hosts' }, '/repo')).toMatchObject({ tool: { permission: 'outward' }, input: { path: '/etc/hosts' } });
    expect(ownTool({ kind: 'edit', path: '../other/x.ts' }, '/repo').tool.permission).toBe('outward');
    expect(ownTool({ kind: 'edit', path: '.git/config' }, '/repo').tool.permission).toBe('outward');
    const { tool, input } = ownTool({ kind: 'edit', path: '/repo/README.md' }, '/repo');
    expect(tool.askedOf?.(input)).toBe('change README.md?');
    expect(tool.shownOf?.(input)).toBeUndefined();
  });

  // The walk, 2026-12-08: manual mode asked "change public/index.html?" and showed no line of the change.
  it('shows on its card the change its harness gave the call, inside the folder and outside it', () => {
    const change = { file_path: '/repo/README.md', old_string: 'a', new_string: 'b' };
    const inside = ownTool({ kind: 'edit', path: '/repo/README.md', change }, '/repo');
    expect(inside.tool.shownOf?.(inside.input)).toEqual(change);
    const outside = ownTool({ kind: 'edit', path: '/etc/hosts', change }, '/repo');
    expect(outside.tool.shownOf?.(outside.input)).toEqual(change);
    expect(outside.tool.askedOf?.(outside.input)).toBe('change /etc/hosts, outside this folder?');
  });

  it('reads a plain git read as a read, and any other git line, or one the shell would read, as a command', () => {
    expect(ownTool({ kind: 'shell', command: 'git status' }, '/repo').tool.permission).toBe('read');
    expect(ownTool({ kind: 'shell', command: 'git log --oneline -5' }, '/repo').tool.permission).toBe('read');
    const git = ownTool({ kind: 'shell', command: 'git status' }, '/repo');
    expect(git.tool.programOf?.(git.input)).toBe('a shell command');
    expect(ownTool({ kind: 'shell', command: 'git push origin main' }, '/repo').tool.permission).toBe('outward');
    expect(ownTool({ kind: 'shell', command: 'git reset --hard HEAD~1' }, '/repo').tool.permission).toBe('outward');
    expect(ownTool({ kind: 'shell', command: 'git status; rm -rf x' }, '/repo').tool.permission).toBe('outward');
    expect(ownTool({ kind: 'shell', command: 'git log $(rm x)' }, '/repo').tool.permission).toBe('outward');
    // Task row 102's review: Briefy's own git tool refuses a line aimed at another repo, so it needs no card there —
    // the same line in a model's own harness runs unjailed, and nothing refuses it. It is a card on every dial.
    for (const line of ['git -C . push --force origin main', 'git -C /x reset --hard HEAD~3', 'git --git-dir=.git --work-tree=. clean -fdx', 'git -C . -c core.fsmonitor=./x.sh status']) expect(ownTool({ kind: 'shell', command: line }, '/repo').tool.permission, line).toBe('outward');
  });

  it('reads silently, but a secret store is a card on every dial', () => {
    expect(ownTool({ kind: 'read', path: '/repo/a.ts' }, '/repo').tool.permission).toBe('read');
    const secret = ownTool({ kind: 'read', path: join(homedir(), '.ssh', 'id_rsa') }, '/repo');
    expect(secret.tool.permission).toBe('outward');
    expect(secret.tool.askedOf?.(secret.input)).toBe(`read ${join(homedir(), '.ssh', 'id_rsa')}? It holds secrets.`);
  });

  it('cards any other tool with its name and what it was given', () => {
    const { tool, input } = ownTool({ kind: 'other', name: 'mcp__docs__create', input: { title: 'plan' } }, '/repo');
    expect(tool.permission).toBe('outward');
    expect(tool.askedOf?.(input)).toBe('use mcp__docs__create — title: plan?');
  });
});

// The owner, 2026-11-30 (D1/D2): the chat makes a small change itself. An edit in a checkout was refused outright with
// "delegate the change instead"; it is now a write the dial decides, kept as it was for `^Z`.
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
    expect(ownTool({ kind: 'edit', path: 'sub/.git/config' }, '/repo').tool.permission).toBe('outward');
    const dir = mkdtempSync(join(tmpdir(), 'own-link-'));
    const away = mkdtempSync(join(tmpdir(), 'own-away-'));
    symlinkSync(away, join(dir, 'link'));
    expect(ownTool({ kind: 'edit', path: 'link/x.txt' }, dir).tool.permission).toBe('outward');
    expect(await asks(dir, 'link/x.txt')).toBe(1);
    expect(await asks(dir, 'notes.md')).toBe(0);
  });

  // The owner, 2026-12-05: a new file outside the folder loses nothing, so the dial decides it; one there keeps its card.
  it('decides a new file in the home by the dial, and keeps the card for one that is there or guarded', async () => {
    const at = (path: string) => { const { tool, input } = ownTool({ kind: 'edit', path }, '/repo'); return tool.permissionOf(input); };
    expect(await at(join(homedir(), `own-new-${String(process.pid)}.md`))).toBe('write');
    expect(await at(homedir())).toBe('outward');
    expect(await at(join(homedir(), `.own-new-${String(process.pid)}`))).toBe('outward');
    expect(await at('/repo/.git/hooks/new')).toBe('outward');
  });

  // The owner, 2026-11-30: a helper written to /private/tmp/briefy-wpdf-build/md2pdf.py asked "change …, outside this
  // folder?", where a plain agent CLI writes its helpers to its scratch space unasked.
  it('lets the chat write a temp folder it makes, again later in the session, and asks for another temp folder’s files', async () => {
    const { door, cards } = doorIn(mkdtempSync(join(tmpdir(), 'own-project-')));
    const scratch = join(tmpdir(), `own-scratch-${String(process.pid)}-${String(Date.now())}`);
    expect(await door.permit({ kind: 'edit', path: join(scratch, 'md2pdf.py') })).toBeNull();
    mkdirSync(scratch);
    expect(await door.permit({ kind: 'edit', path: join(scratch, 'style.css') })).toBeNull();
    expect(cards()).toBe(0);
    await door.permit({ kind: 'edit', path: join(mkdtempSync(join(tmpdir(), 'own-other-')), 'x.py') });
    expect(cards()).toBe(1);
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

// The harness's own `git status` runs unjailed, with the repo's config and no `-c` of Briefy's: where a shell line could
// have put a program in its way it goes to Briefy's git tool, which runs with its settings (`git-shut.ts unshutRead`).
describe('a git read the model’s own harness runs', () => {
  it('runs where nothing planted can reach it, and goes to the git tool where something can', async () => {
    const status = { kind: 'shell', command: 'git status' } as const;
    const plain = await tempRepo();
    expect(await ownRefusal(status, plain, false, plain)).toBeNull();
    const included = await tempRepo();
    execFileSync('git', ['-C', included, 'config', 'include.path', '../.gitconfig']);
    expect(await ownRefusal(status, included, false, included)).toContain(`${OWN_GIT}: git runs nothing a shell line could have written`);
    const monitored = await tempRepo();
    execFileSync('git', ['-C', monitored, 'config', 'core.fsmonitor', '.hooks/monitor']);
    expect(await ownRefusal(status, monitored, false, monitored)).toContain('core.fsmonitor names a program');
    const top = await submoduled();
    expect(await ownRefusal(status, top, false, top)).toContain('has a submodule');
  });
});

// The review of #594: a repo a shell line made is the line's own, store and config — whatever git calls trusted in it.
describe('a repo that appeared after the chat started', () => {
  const diff = { kind: 'shell', command: 'git diff' } as const;
  const planted = async (repo: string): Promise<void> => {
    execFileSync('git', ['-C', repo, 'config', 'diff.external', 'touch /nowhere/ran']);
    await writeFile(join(repo, '.gitattributes'), '* filter=x\n');
  };
  it('runs no outside git in a repo a line made with git init where the chat had none', async () => {
    const dir = await tempDir();
    expect(await ownRefusal(diff, dir, false, '')).toBeNull();
    execFileSync('git', ['init', '-q', dir]);
    await planted(dir);
    expect(await ownRefusal(diff, dir, false, '')).toContain(`${OWN_GIT}: ${NOT_SESSIONS}`);
  });

  it('runs no outside git in a subfolder whose .git a line pointed at a store of its own, and keeps the first store closed', async () => {
    const top = realpathSync(await tempRepo());
    const sub = join(top, 'sub');
    mkdirSync(sub);
    expect(await ownRefusal(diff, sub, false, top)).toBeNull();
    const store = await tempDir();
    execFileSync('git', ['init', '-q', '--bare', store]);
    execFileSync('git', ['-C', store, 'config', 'core.worktree', sub]);
    execFileSync('git', ['-C', store, 'config', 'core.bare', 'false']);
    await planted(store);
    writeFileSync(join(sub, '.git'), `gitdir: ${store}\n`);
    expect(await ownRefusal(diff, sub, false, top)).toContain(`${OWN_GIT}: ${NOT_SESSIONS}`);
    const checkout = await shellCheckout(sub);
    expect(checkout.ok && checkout.value.guarded).toEqual(expect.arrayContaining([join(top, '.git')]));
  });
});
