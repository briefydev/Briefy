// Briefy in the Mac's menu bar (`menu-bar.ts`): the item the daemon starts, when, what it says, and that it goes with
// the daemon and with `menu-bar.off`. No window server here: the item's start is a fake that records.
import { EventEmitter } from 'node:events';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import type { Stamped } from '../core/events.js';
import { keepMenuBar, MARK, MENU_FILE, MENU_OFF, MENU_SCRIPT, menuCommand, openChats, menuStatus, menuVerb, menuWanted, stopQuestion, type MenuState } from './menu-bar.js';

const STOP = { file: '/bin/briefy', args: ['stop'], env: {} };
const FORCE = { file: '/bin/briefy', args: ['stop', '--force'], env: {} };

/** A fake item: what it was started with, whether it was killed, and a way to make it quit. */
const fakeItem = (): { readonly started: (readonly string[])[]; readonly killed: () => number; readonly quit: (code: number) => void; readonly start: (c: readonly string[]) => EventEmitter & { kill: () => boolean } } => {
  const started: (readonly string[])[] = [];
  const items: (EventEmitter & { kill: () => boolean })[] = [];
  let killed = 0;
  return {
    started, killed: () => killed,
    quit: (code) => { items.at(-1)?.emit('exit', code); },
    start: (c) => {
      started.push(c);
      const item = Object.assign(new EventEmitter(), { kill: () => { killed += 1; return true; } });
      items.push(item);
      return item;
    },
  };
};
const there = (file: string): Promise<boolean> => access(file).then(() => true, () => false);

describe('Briefy in the menu bar', () => {
  it('is wanted only on a Mac, on the person’s own home', () => {
    expect([
      menuWanted({ platform: 'darwin', home: '/Users/a/.briefy', own: '/Users/a/.briefy' }),
      menuWanted({ platform: 'linux', home: '/home/a/.briefy', own: '/home/a/.briefy' }),
      menuWanted({ platform: 'darwin', home: '/Users/a/.briefy-test.1/home', own: '/Users/a/.briefy' }),
    ]).toEqual([true, false, false]);
  });

  it('says what the daemon is doing, and asks before a stop that ends work', () => {
    const states: MenuState[] = [{ working: 0, waiting: 0 }, { working: 2, waiting: 1 }, { working: 1, waiting: 0 }, { working: 0, waiting: 2 }];
    expect(states.map(menuStatus)).toEqual(['Briefy is running · nothing working', 'Briefy is running · 2 working · 1 waits on you', 'Briefy is running · 1 working', 'Briefy is running · 2 wait on you']);
    expect(states.map(stopQuestion)).toEqual([null, '3 tasks are still open in Briefy. Stopping ends them; a worker’s branch stays.', '1 task is still open in Briefy. Stopping ends it; a worker’s branch stays.', '2 tasks are still open in Briefy. Stopping ends them; a worker’s branch stays.']);
  });

  it('starts the item with osascript, handing it the daemon’s pid, its file and Briefy’s own stop', () => {
    const command = menuCommand({ pid: 42, file: '/h/menu-bar.json', off: '/h/menu-bar.off', stop: STOP, force: FORCE, tickMs: 3000 });
    expect(command.slice(0, 4)).toEqual(['osascript', '-l', 'JavaScript', '-e']);
    expect(command[4]).toContain('$.getppid() !== o.pid');
    expect(JSON.parse(command[5] ?? '')).toEqual({ pid: 42, file: '/h/menu-bar.json', off: '/h/menu-bar.off', stop: { file: '/bin/briefy', args: ['stop'] }, force: { file: '/bin/briefy', args: ['stop', '--force'] }, tickMs: 3000, mark: MARK });
  });

  it('counts the chat answering as work, from its turn events, by repo', () => {
    const heard: ((e: Stamped) => void)[] = [];
    const chats = openChats((l) => heard.push(l));
    const say = (e: Stamped): void => { for (const l of heard) l(e); };
    const started = (turnId: string, kind: 'chat' | 'command', repo: string): Stamped => ({ type: 'turn.started', turnId, kind, input: 'x', seq: 1, at: 0, repo });
    say(started('t1', 'chat', '/a'));
    say(started('t1', 'chat', '/b'));
    say(started('t2', 'command', '/a'));
    expect(chats()).toBe(2);
    say({ type: 'turn.done', turnId: 't1', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: 1, totalMs: 1, seq: 2, at: 0, repo: '/a' });
    expect([chats(), menuStatus({ working: 0, waiting: 0, chatting: chats() })]).toEqual([1, 'Briefy is running · the chat is answering']);
  });

  it('shows Briefy’s mark for light and dark bars, and offers no hide in the menu', () => {
    const png = (b64: string): string => Buffer.from(b64, 'base64').subarray(1, 4).toString('latin1');
    expect([png(MARK.light), png(MARK.dark)]).toEqual(['PNG', 'PNG']);
    expect([MENU_SCRIPT.includes('o.mark.light'), MENU_SCRIPT.includes('NSAppearanceNameDarkAqua'), /hide/iu.test(MENU_SCRIPT)]).toEqual([true, true, false]);
  });

  it('writes what the daemon does, starts the item once, takes it down for menu-bar.off, and goes with the daemon', async () => {
    const home = await tempDir();
    const item = fakeItem();
    let state: MenuState = { working: 1, waiting: 0 };
    const menu = keepMenuBar({ home, state: () => state, stop: STOP, force: FORCE, log: () => undefined, start: item.start, tickMs: 20 });
    await vi.waitFor(async () => { expect(JSON.parse(await readFile(join(home, MENU_FILE), 'utf8'))).toMatchObject({ working: 1, line: 'Briefy is running · 1 working' }); });
    state = { working: 0, waiting: 0 };
    await vi.waitFor(async () => { expect(JSON.parse(await readFile(join(home, MENU_FILE), 'utf8'))).toMatchObject({ line: 'Briefy is running · nothing working', ask: null }); });
    expect(item.started).toHaveLength(1);
    await writeFile(join(home, MENU_OFF), '');
    await vi.waitFor(() => { expect(item.killed()).toBe(1); });
    await menu.stop();
    expect([item.started.length, await there(join(home, MENU_FILE))]).toEqual([1, false]);
  });

  it('starts an item that quit by itself again, three times in a daemon’s life at most', async () => {
    const home = await tempDir();
    const item = fakeItem();
    const logged: string[] = [];
    const menu = keepMenuBar({ home, state: () => ({ working: 0, waiting: 0 }), stop: STOP, force: FORCE, log: (line) => logged.push(line), start: item.start, tickMs: 10 });
    for (const n of [1, 2, 3]) {
      await vi.waitFor(() => { expect(item.started).toHaveLength(n); });
      item.quit(1);
    }
    expect([item.started.length, logged.at(-1)]).toEqual([3, 'the menu bar item quit (1); not started again in this daemon']);
    await menu.stop();
  });

  it('hides and brings back the icon with briefy menu off and on', async () => {
    const home = await tempDir();
    const said = [await menuVerb('off', home), await there(join(home, MENU_OFF)), await menuVerb('on', home), await there(join(home, MENU_OFF)), await menuVerb('maybe', home)];
    expect(said.map((x) => (typeof x === 'boolean' ? x : x.ok))).toEqual([true, true, true, false, false]);
  });
});
