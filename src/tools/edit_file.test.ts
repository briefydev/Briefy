// A small change made by the chat itself, where its model has no harness of its own (task row 99): one exact piece of
// text replaced or one new file, never outside the folder or in git's store, and kept first so ^Z puts it back.
import { describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lastUndo } from '../core/undo.js';
import { editFile } from './edit_file.js';
import { watchedCtx } from './fixture.js';
import { askingPermits, createDispatcher, PLANNED } from '../harness/dispatch.js';
import { createRegistry } from './registry.js';

const folder = (): ReturnType<typeof watchedCtx> => watchedCtx('edit-file');

describe('edit_file', () => {
  // The owner, 2026-11-30 (D1/D2): one rule on every route. A checkout edit was refused here with "delegate the change
  // instead"; it is now an edit ^Z undoes, which the dial decides as the native routes' edits (`own.test.ts`).
  it.each([
    { profile: 'auto-edits', turnKind: 'chat', asks: 0, edited: 1, after: 'after\n' },
    { profile: 'full-auto', turnKind: 'chat', asks: 0, edited: 1, after: 'after\n' },
    { profile: 'manual', turnKind: 'chat', asks: 1, edited: 1, after: 'after\n' },
    { profile: 'plan', turnKind: 'chat', asks: 0, edited: 0, after: 'before\n' },
    { profile: 'auto-edits', turnKind: 'event', asks: 1, edited: 1, after: 'after\n' },
  ] as const)('edits a checkout file on $profile ($turnKind turn) with $asks card(s) and $edited ^Z copy', async ({ profile, turnKind, asks, edited, after }) => {
    const { dir, ctx, events } = folder();
    const checkout = join(dir, 'project');
    mkdirSync(checkout);
    writeFileSync(join(checkout, '.git'), 'gitdir: elsewhere\n');
    writeFileSync(join(checkout, 'a.ts'), 'before\n');
    const ask = vi.fn().mockResolvedValue('y');
    const context = { ...ctx, ask, turnKind, tasks: { ...ctx.tasks, profile: () => profile, shadow: () => ({ state: 'live' as const, line: '', mayConfirm: false }) } };
    const gate = createDispatcher({ registry: createRegistry([editFile]), bus: ctx.bus, permits: askingPermits, context: () => context });
    const said = await gate.call('c1', 'edit_file', { path: 'project/a.ts', old: 'before', new: 'after' });
    expect(said.ok ? '' : said.error).toEqual(edited === 1 ? '' : PLANNED);
    expect(ask).toHaveBeenCalledTimes(asks);
    expect(events.filter((e) => e.type === 'chat.edited')).toHaveLength(edited);
    expect(readFileSync(join(checkout, 'a.ts'), 'utf8')).toBe(after);
    // A checkout's own git file is never changed, on any dial.
    expect((await gate.call('c2', 'edit_file', { path: 'project/.git', old: 'gitdir', new: 'x' })).ok).toBe(false);
    expect(readFileSync(join(checkout, '.git'), 'utf8')).toBe('gitdir: elsewhere\n');
  });

  // The review of #562: a link that leads out of the folder is outside, by the path it really has.
  it('shows its card the change in the shape every diff here is drawn from', () => {
    expect(editFile.shownOf?.({ path: 'notes.txt', old: 'befor', new: 'before' })).toEqual({ file_path: 'notes.txt', old_string: 'befor', new_string: 'before' });
    expect(editFile.shownOf?.({ path: 7 })).toBeUndefined();
  });

  it('refuses a path through a link that leads out of the folder, and writes nothing there', async () => {
    const { dir, ctx } = folder();
    const away = mkdtempSync(join(tmpdir(), 'edit-away-'));
    symlinkSync(away, join(dir, 'link'));
    expect(await editFile.invoke({ path: 'link/x.txt', old: '', new: 'z' }, ctx)).toEqual({ ok: false, error: 'link/x.txt leads outside this folder: edit_file changes files in it only' });
    expect(existsSync(join(away, 'x.txt'))).toBe(false);
  });

  it('replaces one exact piece of text, keeps the file as it was, and ^Z offers it back', async () => {
    const { dir, ctx, events } = folder();
    writeFileSync(join(dir, 'README.md'), '# shop\nrun npm test\n');
    expect(await editFile.invoke({ path: 'README.md', old: 'npm test', new: 'bun test' }, ctx)).toEqual({ ok: true, value: 'changed README.md' });
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe('# shop\nrun bun test\n');
    const edited = events.find((e) => e.type === 'chat.edited');
    expect(edited?.type === 'chat.edited' ? readFileSync(edited.kept ?? '', 'utf8') : '').toBe('# shop\nrun npm test\n');
    expect(lastUndo(events)).toMatchObject({ method: 'chat.unedit', says: 'put README.md back as it was before the chat changed it' });
  });

  it('replaces the file whole, and keeps its mode, a link to it, its other name and a folder that takes no new file', async () => {
    const { dir, ctx } = folder();
    const at = (name: string): string => join(dir, name);
    const edit = async (path: string): Promise<string> => {
      const said = await editFile.invoke({ path, old: 'before', new: 'after' }, ctx);
      return said.ok ? readFileSync(at(path), 'utf8') : said.error;
    };
    for (const name of ['run.sh', 'linked.txt', 'twice.txt']) writeFileSync(at(name), 'before\n');
    chmodSync(at('run.sh'), 0o755);
    symlinkSync('linked.txt', at('link.txt'));
    linkSync(at('twice.txt'), at('again.txt'));
    mkdirSync(at('shut'));
    writeFileSync(join(dir, 'shut', 'a.txt'), 'before\n');
    chmodSync(at('shut'), 0o555);
    const was = statSync(at('run.sh')).ino;
    try {
      expect([await edit('run.sh'), await edit('link.txt'), await edit('twice.txt'), await edit('shut/a.txt')]).toEqual(['after\n', 'after\n', 'after\n', 'after\n']);
    } finally {
      chmodSync(at('shut'), 0o755);
    }
    expect(statSync(at('run.sh')).ino).not.toBe(was);
    expect(statSync(at('run.sh')).mode & 0o777).toBe(0o755);
    expect([lstatSync(at('link.txt')).isSymbolicLink(), readFileSync(at('linked.txt'), 'utf8'), readFileSync(at('again.txt'), 'utf8')]).toEqual([true, 'after\n', 'after\n']);
    expect([...readdirSync(dir), ...readdirSync(at('shut'))].filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('keeps every change where a turn makes several to one file side by side', async () => {
    const { dir, ctx } = folder();
    writeFileSync(join(dir, 'a.ts'), 'one\ntwo\nthree\n');
    const said = await Promise.all([['one', '1'], ['two', '2'], ['three', '3']].map(([was = '', now = '']) => editFile.invoke({ path: 'a.ts', old: was, new: now }, ctx)));
    expect(said.map((r) => r.ok)).toEqual([true, true, true]);
    expect(readFileSync(join(dir, 'a.ts'), 'utf8')).toBe('1\n2\n3\n');
  });

  it('makes several changes to one file in one go, all of them or none', async () => {
    const { dir, ctx, events } = folder();
    writeFileSync(join(dir, 'a.ts'), 'one\ntwo\nthree\n');
    const more = [{ old: 'two', new: '2' }, { old: 'three', new: '3' }];
    expect(await editFile.invoke({ path: 'a.ts', old: 'one', new: '1', more }, ctx)).toEqual({ ok: true, value: 'changed a.ts' });
    expect(readFileSync(join(dir, 'a.ts'), 'utf8')).toBe('1\n2\n3\n');
    expect(events.filter((e) => e.type === 'chat.edited')).toHaveLength(1);
    const refused = await editFile.invoke({ path: 'a.ts', old: '1', new: 'one', more: [{ old: 'two', new: '2' }] }, ctx);
    expect(refused.ok ? '' : refused.error).toContain('nothing was changed — more[0]');
    expect(readFileSync(join(dir, 'a.ts'), 'utf8')).toBe('1\n2\n3\n');
    expect(editFile.shownOf?.({ path: 'a.ts', old: 'one', new: '1', more })).toEqual({ file_path: 'a.ts', edits: [{ old_string: 'one', new_string: '1' }, { old_string: 'two', new_string: '2' }, { old_string: 'three', new_string: '3' }] });
  });

  // Walk 8, 2026-12-08: a turn's files go back together. This tool keeps a copy at every change, so a file changed
  // twice goes back through both, to before the first.
  it('names its chat’s run on each change, so one ^Z takes the turn’s files back together', async () => {
    const { dir, ctx, events } = folder();
    const turn = { ...ctx, run: 'r1' };
    writeFileSync(join(dir, 'README.md'), 'one\n');
    await editFile.invoke({ path: 'README.md', old: 'one', new: 'two' }, turn);
    await editFile.invoke({ path: 'README.md', old: 'two', new: 'three' }, turn);
    await editFile.invoke({ path: 'notes.md', old: '', new: 'hello\n' }, turn);
    const undo = lastUndo(events);
    expect(undo).toMatchObject({ method: 'chat.unedit', says: "take back the chat's changes to 2 files: 1 goes back as it was and 1 it made is removed (README.md, notes.md)" });
    expect(undo.kind === 'call' ? undo.params['files'] : []).toHaveLength(3);
  });

  it('makes a new file, which ^Z removes', async () => {
    const { dir, ctx, events } = folder();
    expect(await editFile.invoke({ path: 'docs/notes.md', old: '', new: 'hello\n' }, ctx)).toEqual({ ok: true, value: 'made docs/notes.md' });
    expect(readFileSync(join(dir, 'docs', 'notes.md'), 'utf8')).toBe('hello\n');
    expect(lastUndo(events)).toMatchObject({ says: 'remove notes.md, which the chat made' });
  });

  it('refuses text that is not there once, a new file that is there, and anything outside the folder or in git', async () => {
    const { dir, ctx } = folder();
    writeFileSync(join(dir, 'a.ts'), 'x\nx\n');
    expect(await editFile.invoke({ path: 'a.ts', old: 'y', new: 'z' }, ctx)).toEqual({ ok: false, error: '`old` does not stand in a.ts: read it again and copy the text exactly' });
    expect(await editFile.invoke({ path: 'a.ts', old: 'x', new: 'z' }, ctx)).toEqual({ ok: false, error: '`old` stands 2 times in a.ts: give more of the text around it, so it names one place' });
    expect(await editFile.invoke({ path: 'a.ts', old: '', new: 'z' }, ctx)).toEqual({ ok: false, error: 'a.ts is there already: name the text to replace in `old`' });
    expect(await editFile.invoke({ path: '../elsewhere.ts', old: '', new: 'z' }, ctx)).toEqual({ ok: false, error: '../elsewhere.ts is outside this folder: edit_file changes files in it only' });
    expect(await editFile.invoke({ path: '.git/config', old: '', new: 'z' }, ctx)).toEqual({ ok: false, error: 'git’s own files are not edit_file’s: use git' });
    expect(readFileSync(join(dir, 'a.ts'), 'utf8')).toBe('x\nx\n');
  });
});
