// A guarded path stays where its reader looks (task row 124): every folder it lies in pinned, on both backends, and on
// bubblewrap one not there held by an empty read-only folder — each drawn here as the jail's own lines.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { bwrapArgs, jailFor, seatbeltProfile, type JailSpec } from './jail.js';
import { tempDir } from './fixture.js';
import { hostBackend, needs, onHost } from './jail-fixture.js';
import { paths } from '../core/paths.js';
import { dirname, join } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';

const spec = (over: Partial<JailSpec> = {}): JailSpec => ({ backend: 'seatbelt', worktree: '/wt/task-1', writable: [], net: 'none', home: '/Users/dev', denied: [], guarded: [], vendor: [], ...over });

/** A checkout with the repo's own Copilot settings in it, and the hooks folder it does not have. */
const checkout = async (): Promise<{ readonly worktree: string; readonly settings: string; readonly hooks: string; readonly build: string }> => {
  const worktree = await tempDir();
  const settings = join(worktree, '.github', 'copilot', 'settings.json');
  mkdirSync(join(worktree, '.github', 'copilot'), { recursive: true });
  writeFileSync(settings, '{}');
  const build = join(worktree, 'dist');
  mkdirSync(build);
  return { worktree, settings, hooks: join(worktree, '.github', 'hooks'), build };
};

/** A repo under a folder the jail writes, with one checkout's git dir in its `.git`, a name guarded inside that. */
const sharedStore = async (): Promise<{ readonly s: JailSpec; readonly store: string; readonly gitdir: string; readonly own: string }> => {
  const temp = realpathSync(await tempDir()), store = join(temp, 'repo', '.git'), gitdir = join(store, 'worktrees', 'task-1'), own = join(gitdir, 'commondir');
  mkdirSync(gitdir, { recursive: true });
  writeFileSync(own, '');
  return { s: spec({ worktree: temp, writable: [gitdir], guarded: [own, store] }), store, gitdir, own };
};

// Your `.git` is guarded as one folder with the checkout's own git dir open in it: a name not made yet is held too.
describe('a guarded folder that holds a writable root', () => {
  it('is closed whole on seatbelt but inside that root, whose own guarded names stay closed', async () => {
    const { s, store, gitdir, own } = await sharedStore(), { rules } = jailFor(s), profile = seatbeltProfile(s);
    expect([store, join(store, 'config'), join(store, 'not-made-yet'), join(store, 'worktrees', 'task-2', 'HEAD'), gitdir, own].map((p) => rules.writes(p))).toEqual([false, false, false, false, false, false]);
    expect([join(gitdir, 'HEAD'), join(store, '..', 'a.ts')].map((p) => rules.writes(p))).toEqual([true, true]);
    expect(profile).toContain(`(deny file-write* (require-all (subpath "${store}") (require-not (subpath "${gitdir}"))))`);
    expect(profile).toContain(`(deny file-write* (literal "${gitdir}"))`);
    expect(profile).toContain(`(deny file-write* (subpath "${own}"))`);
  });

  onHost('is bound read-only on bubblewrap after the folder it lies in, then that root over it, then the names guarded there', async () => {
    const { s, store, gitdir, own } = await sharedStore();
    const args = bwrapArgs({ ...s, backend: 'bwrap' }).join(' ');
    const order = [`--bind ${join(store, '..')} ${join(store, '..')} `, `--ro-bind ${store} ${store} `, `--bind ${gitdir} ${gitdir} `, `--ro-bind ${own} ${own} `].map((mount) => args.lastIndexOf(mount));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // The folder between them is never a mount of its own: it would come back writable.
    expect(args).not.toContain(`--bind ${join(store, 'worktrees')} `);
  });
});

describe('a guarded path in a writable checkout', () => {
  it('keeps a checkout under writable scratch read-only except pinned build output', async () => {
    const { worktree, build } = await checkout();
    const source = join(worktree, 'source.ts');
    writeFileSync(source, 'before\n');
    const at = realpathSync(worktree);
    const output = realpathSync(build);
    const specification = spec({ worktree, readOnly: { root: worktree, writable: [build] } });
    const boundary = jailFor(specification);
    expect([boundary.rules.reads(source), boundary.rules.writes(source), boundary.rules.writes(join(worktree, 'new.ts')), boundary.rules.writes(worktree)]).toEqual([true, false, false, false]);
    expect([boundary.rules.writes(join(build, 'out.js')), boundary.rules.writes(build)]).toEqual([true, false]);
    expect(boundary.rules.writes(dirname(worktree))).toBe(false);
    const profile = seatbeltProfile(specification);
    expect(profile).toContain(`(deny file-write* (require-all (subpath "${at}") (require-not (subpath "${output}"))))`);
    expect(profile).toContain(`(deny file-write* (literal "${output}"))`);
    expect(profile).toContain(`(literal "${dirname(at)}")`);
  });

  onHost('mounts the checkout read-only after writable scratch, then opens build output on bubblewrap', async () => {
    const { worktree, build } = await checkout();
    const [at, output] = [realpathSync(worktree), realpathSync(build)];
    const mounts = bwrapArgs(spec({ backend: 'bwrap', worktree, readOnly: { root: worktree, writable: [build] } })).join(' ');
    const readonly = mounts.indexOf(`--ro-bind ${at} ${at}`);
    expect(readonly).toBeGreaterThan(mounts.indexOf(`--bind ${at} ${at}`));
    expect(mounts.indexOf(`--bind ${output} ${output}`)).toBeGreaterThan(readonly);
  });

  it('has every folder it lies in pinned on seatbelt — one that is there; the checkout itself only from being moved', async () => {
    const c = await checkout();
    const p = seatbeltProfile(spec({ worktree: c.worktree, guarded: [c.settings, join(c.worktree, 'absent', 'deep', 'x.json')] }));
    const [github, copilot] = [join(c.worktree, '.github'), join(c.worktree, '.github', 'copilot')].map((d) => realpathSync(d));
    expect(p).toContain(`(literal "${github ?? ''}")`);
    expect(p).toContain(`(literal "${copilot ?? ''}")`);
    // Of the checkout itself, only that it stays: its mode and its times are the worker's to write.
    const at = realpathSync(c.worktree), rules = p.split('\n').filter((line) => line.includes(`(literal "${at}")`));
    expect(rules).toEqual([expect.stringMatching(/^\(deny file-write-unlink /u)]);
    expect(p).not.toContain(`(literal "${realpathSync(c.worktree)}/absent`);
    const allowed = jailFor(spec({ worktree: c.worktree, guarded: [c.settings] })).rules;
    expect([allowed.writes(join(c.worktree, '.github')), allowed.writes(join(c.worktree, '.github', 'workflows', 'ci.yml')), allowed.writes(c.settings)]).toEqual([false, true, false]);
  });

  // A folder below the checkout with no settings folder yet stays where it is; a path not there, spelled through a link,
  // is held where the kernel will spell it.
  it('has the folders a guarded path not there lies in pinned on seatbelt, and is held as the disk spells it', async () => {
    const c = await checkout();
    const sub = join(c.worktree, 'sub');
    mkdirSync(sub);
    const linked = join(c.worktree, 'linked');
    symlinkSync(sub, linked);
    const p = seatbeltProfile(spec({ worktree: c.worktree, guarded: [join(sub, '.claude'), join(linked, '.mcp.json')] }));
    const at = realpathSync(sub);
    expect(p).toContain(`(literal "${at}")`);
    expect(p).toContain(`(subpath "${at}/.claude")`);
    expect(p).toContain(`(subpath "${at}/.mcp.json")`);
    const rules = jailFor(spec({ worktree: c.worktree, guarded: [join(sub, '.claude')] })).rules;
    expect([rules.writes(sub), rules.writes(join(sub, '.claude', 'settings.json')), rules.writes(join(sub, 'notes.md'))]).toEqual([false, false, true]);
  });

  // A guarded name that is a link to nothing is held as itself too, so it cannot be removed and made again as a folder.
  it('holds a guarded name that is a dangling link at the link and at where it points', async () => {
    const c = await checkout();
    const dang = join(c.worktree, 'dang');
    mkdirSync(dang);
    const link = join(dang, '.claude');
    symlinkSync(join(c.worktree, 'nowhere'), link);
    const at = realpathSync(dang);
    const p = seatbeltProfile(spec({ worktree: c.worktree, guarded: [link] }));
    expect(p).toContain(`(subpath "${join(at, '.claude')}")`);
    expect(p).toContain(`(subpath "${join(realpathSync(c.worktree), 'nowhere')}")`);
    const rules = jailFor(spec({ worktree: c.worktree, guarded: [link] })).rules;
    expect([rules.writes(join(link, 'settings.json')), rules.writes(join(dang, 'notes.md'))]).toEqual([false, true]);
  });

  onHost('has them bound as mounts of themselves on bubblewrap, right after the checkout and before a hiding inside it', async () => {
    const c = await checkout();
    const hidden = join(c.worktree, '.github', 'copilot', 'secret');
    mkdirSync(hidden);
    const args = bwrapArgs(spec({ backend: 'bwrap', worktree: c.worktree, guarded: [c.settings], denied: [hidden] })).join(' ');
    const github = realpathSync(join(c.worktree, '.github'));
    const pin = args.indexOf(`--bind ${github} ${github}`);
    expect(pin).toBeGreaterThan(args.indexOf(`--bind ${realpathSync(c.worktree)} `));
    expect(pin).toBeLessThan(args.indexOf(`--tmpfs ${realpathSync(hidden)}`));
    expect(args.indexOf(`--ro-bind ${realpathSync(c.settings)}`)).toBeGreaterThan(pin);
  });

  // A pin is a bind of the folder from your own disk: under the jail's fresh `/tmp` on Linux it would bring yours into it.
  onHost('pins on bubblewrap the folders over it in the process’s TMPDIR, and nothing in the jail’s own /tmp', async () => {
    const elsewhere = realpathSync(await tempDir()), own = mkdtempSync('/tmp/briefy-guard-');
    onTestFinished(() => { rmSync(own, { recursive: true, force: true }); });
    const over = (temp: string): string => {
      const store = join(temp, 'code', 'repo', '.git');
      mkdirSync(store, { recursive: true });
      vi.stubEnv('TMPDIR', temp === own ? '/tmp' : temp);
      onTestFinished(() => { vi.unstubAllEnvs(); });
      return bwrapArgs(spec({ backend: 'bwrap', guarded: [store] })).join(' ');
    };
    const held = over(elsewhere), [code, repo] = [join(elsewhere, 'code'), join(elsewhere, 'code', 'repo')];
    const order = [`--bind ${elsewhere} ${elsewhere} `, `--bind ${code} ${code} `, `--bind ${repo} ${repo} `, `--ro-bind ${join(repo, '.git')} `].map((mount) => held.indexOf(mount));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    expect(over(own)).not.toContain(`--bind ${own}`);
  });

  onHost('keeps every folder over it where it is on macOS, up to the root a jail writes, and what lies in them as writable as before', async (ctx) => {
    needs(ctx, { 'the macOS sandbox': hostBackend() === 'seatbelt' });
    const { s, store, gitdir } = await sharedStore(), repo = dirname(store), temp = dirname(repo);
    const run = (line: string): number | null => { const w = jailFor({ ...s, worktree: '/wt/task-1' }).wrap('/bin/sh', ['-c', line]); return spawnSync(w.file, [...w.args], { cwd: '/' }).status; };
    for (const folder of [repo, temp]) expect(run(`mv '${folder}' '${folder}-moved'`), folder).not.toBe(0);
    expect([run(`touch '${join(store, 'new')}'`), existsSync(join(store, 'new'))]).toEqual([1, false]);
    expect(run(`cd '${repo}' && echo a > a.txt && mkdir sub && mv sub other && rmdir other && touch . && echo b > '${join(gitdir, 'HEAD')}'`)).toBe(0);
  });

  onHost('is held, where not there, by an empty read-only folder on bubblewrap — the folders down to it made and pinned first', async () => {
    const c = await checkout();
    const factory = join(c.worktree, '.factory', 'settings.json');
    const jail = jailFor(spec({ backend: 'bwrap', worktree: c.worktree, guarded: [c.hooks, factory], blanks: [c.hooks, factory] }));
    const args = jail.wrap('true', []).args.join(' ');
    const empty = join(paths.home, 'empty');
    expect(existsSync(empty) && existsSync(join(c.worktree, '.factory'))).toBe(true);
    for (const blank of [c.hooks, factory]) expect(args).toContain(`--ro-bind ${empty} ${join(realpathSync(join(blank, '..')), blank.split('/').at(-1) ?? '')}`);
    const made = realpathSync(join(c.worktree, '.factory'));
    expect(args.indexOf(`--bind ${made} ${made}`)).toBeLessThan(args.indexOf(`--ro-bind ${empty}`));
    // Seatbelt needs none: its rule on the path refuses one made later.
    expect(seatbeltProfile(spec({ worktree: c.worktree, guarded: [c.hooks], blanks: [c.hooks] }))).not.toContain(empty);
  });

  onHost('is not held through a link on the way down: no folder is made through it, and nothing is bound there', async () => {
    const c = await checkout();
    const elsewhere = await tempDir();
    symlinkSync(elsewhere, join(c.worktree, '.cursor'));
    const blank = join(c.worktree, '.cursor', 'deep', 'hooks.json');
    const args = jailFor(spec({ backend: 'bwrap', worktree: c.worktree, guarded: [blank], blanks: [blank] })).wrap('true', []).args.join(' ');
    expect(existsSync(join(elsewhere, 'deep'))).toBe(false);
    expect(args).not.toContain('hooks.json');
  });
});
