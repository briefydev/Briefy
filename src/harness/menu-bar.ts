// **Briefy in the Mac's menu bar** (the owner, 2026-12-04: "show briefy daemon somewhere … in mac bar so that if someone
// wants to complete close briefy he doesnt need to struggle"). A daemon runs with no window of its own, so a person who
// closed every Briefy window had no way to see it was still up, or to stop it, short of a terminal and `briefy stop`.
//
// No app, no build step, no signing: the item is a JavaScript for Automation script the daemon starts with `osascript`,
// on the Cocoa bridge every Mac ships. It shows Briefy's mark — the phone app's own b and pink cursor (`briefy-ios`
// `Icon/Briefy.svg`), a dark b on a light menu bar and a white one on a dark bar — what the daemon is doing, and
// "Stop Briefy". There is no "hide" in the menu (the owner, 2026-12-04: "dont give hide option"): the icon is how a
// person finds and stops Briefy, so it stays while Briefy runs.
//
// **It dies with the daemon**, two ways, as the keep-awake child does (`awake.ts`): the daemon kills it on stop, and
// the script checks every few seconds that its parent is still the daemon that started it, and quits when it is not —
// so a daemon killed with -9 leaves no icon behind saying Briefy runs.
//
// **What it reads is a file, not the socket**: every few seconds the daemon writes what it is doing to `menu-bar.json`
// in its home, only when that changed, and the script reads it — a file read, not a program started, each tick.
//
// **Only the person's own daemon shows one**: on macOS, on the home in `~/.briefy`. A test run, an eval or a second
// daemon on a home of its own sets BRIEFY_HOME, and shows nothing. `briefy menu off` (a terminal switch, not in the menu)
// leaves `menu-bar.off` in the home and the item goes; `briefy menu on` takes that file away and it is back within seconds.
import { spawn } from 'node:child_process';
import type { Stamped } from '../core/events.js';
import { access, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { self, type Command } from '../core/runtime.js';

/** How often the daemon writes what it is doing, and the script reads it and checks its parent. */
export const MENU_TICK_MS = 3000;
/** How often the item is started again after it quit by itself, in one daemon's life: a Mac with no screen session
 *  (an ssh login) fails each time, and that is no reason to try forever. */
const MAX_STARTS = 3;

export const MENU_FILE = 'menu-bar.json';
export const MENU_OFF = 'menu-bar.off';

/** What the item says the daemon is doing. */
/** `chatting`: the chat answering in how many repos — work too, though no worker holds it (owner's walk, 2026-12-04:
 *  the menu said "nothing working" through a three-minute chat build). */
export type MenuState = { readonly working: number; readonly waiting: number; readonly chatting?: number };

/** The status line at the top of the menu. */
export const menuStatus = (s: MenuState): string => {
  const chats = s.chatting ?? 0;
  const parts = [...(chats > 0 ? ['the chat is answering'] : []), ...(s.working > 0 ? [`${String(s.working)} working`] : []), ...(s.waiting > 0 ? [`${String(s.waiting)} ${s.waiting === 1 ? 'waits' : 'wait'} on you`] : [])];
  return `Briefy is running · ${parts.length === 0 ? 'nothing working' : parts.join(' · ')}`;
};

/** What "Stop Briefy" asks before it stops work, or null when nothing would be cut. */
export const stopQuestion = (s: MenuState): string | null => {
  const n = s.working + s.waiting;
  if (n === 0) return null;
  return `${n === 1 ? '1 task is' : `${String(n)} tasks are`} still open in Briefy. Stopping ends ${n === 1 ? 'it' : 'them'}; a worker’s branch stays.`;
};

/** Whether this daemon shows the item: macOS, the person's own home (no BRIEFY_HOME of a test or a second daemon). */
export const menuWanted = (o: { readonly platform: string; readonly home: string; readonly own?: string }): boolean =>
  o.platform === 'darwin' && o.home === (o.own ?? join(homedir(), '.briefy'));

/** What the script is handed: the daemon it belongs to, the file it reads, and the commands its items run. */
export type MenuArgs = { readonly pid: number; readonly file: string; readonly off: string; readonly stop: Command; readonly force: Command; readonly tickMs: number };

/** The command that starts the item: `osascript` on the script, its one argument the JSON of `MenuArgs`. */
export const menuCommand = (a: MenuArgs): readonly string[] =>
  ['osascript', '-l', 'JavaScript', '-e', MENU_SCRIPT, JSON.stringify({ ...a, stop: { file: a.stop.file, args: a.stop.args }, force: { file: a.force.file, args: a.force.args }, mark: MARK })];

/** **Briefy's mark at menu-bar size** (18 pt, drawn at 2x): the b and pink cursor of `briefy-ios` `Icon/Briefy.svg`,
 *  rendered by that repo's own Quick Look method with the background taken away — the b black for a light bar, white
 *  for a dark one. PNG, base64, so the script carries it and no file has to ship beside the binary. */
export const MARK = { light: 'iVBORw0KGgoAAAANSUhEUgAAACoAAAAkCAYAAAD/yagrAAADnklEQVR42s2YT2hURxzHP/Pe2w2pTRWJUlBTyEUMevAPFrRKhIjtQb2o2EtBvHsUFTx5EOpFxJ6UnjRIBUEPpRdLFIQcSkDaiKRQiiGiiaE0TYzN7pvpId+x04e72W12FgeGfe/NvH3f+c3v9/19fwPwJzCvPqvfOyy2lPekZUAnUNK9AwxQbuVHHBgODe4kK3eRVxzOmIZeNM6Rdhr+nvstEzjfrKzoWgLw6HepuX0s5+DgPspd93E5ZFlzf2JSyNJXWdT9mhxdtFyadoNzVOYr2sVGUXrLrsra42G2qq+mGJM0aVLALTQDNPl3iW/92TbmAw36ZB20WYMAqQHKaDxvR9TXaymwoOseoBf4QJT2OzAhkCawcluBGo0tALuA88BegfRtFvgJuAYMBta3MYDWcuyq+pfAQ+BzgbSyoAM+BPqBm8D3wFqNJ+0A6u+3AdeBb7X9lcAPfVA5PasCXwD3gW49T2ID9b62ATgJdAhMSYA9yDzw4UwL2QzcCLJbW7beyT+NwEwBo8AY8FrPTBA8JYE9IHfJmyP25QEtA4+Bw8BGWawP2AScBuYKYBNdn9VC8thAfUAMA58B94A/NJYDz4BLst6cwLlAI2wBdgDu9tSTJBZQ719vgK9EQeXA54x6B/AIuFCgJP87ADA6NxkNqBWQH4BfAy51wUKc/DERM8y8Q3FtBVhd6nQxLQowtETkWs2dBn4uLBJgPcDulT02Nj1NNJAOPVVNFNwGJQO29w7Y2FGfN5G7bW0hGS/qPbDuIHDqVBg4zS2Cm/+PcI5o0Z1LWNPzZ6f4NeRRgBcAMenJR+9h4KOghiq2kuYdBD4OpJ638mhsejICtwa4HKgln9N9vl+QWvq6EEQ+wIZi0xNB+jsh9bQhUEm5wO8BfgQ+CdSSp6fnkobm1LpP89jCORGwE8ARpdNxZalNwPZCuvXXGXBVqbWlomQphV8FuoD9dTSBF9qZstmVoI5KW7n1Lug+48wAv+jjuVKmV/228K6v1WeB47Jmy+unJBAdJgiGYamgi7JKKQgYG/ir0di4ypURzbcxiruJ4KwpD4QywDmNn/H5u9CmgVtSUS9j6NAQaF+N4s5b/BuVGP0i9xXSp09l+algbh6zXP5riTyeqo6/q/4uOrOxyuQQqKmTywl8sdaRTvRTEg+0keh0ywJkUgduOSzg2nWal2EyMcv/ElQdcYH2Y3kAuMoY1flpjOnC2cb1qjEWkyY4O/IPzJoYcsEsgcAAAAAASUVORK5CYII=', dark: 'iVBORw0KGgoAAAANSUhEUgAAACoAAAAkCAYAAAD/yagrAAAD8ElEQVR42s2YT2gdVRTGf9/MvBdijbhIigur4EYa04V/6EJUKiiti9qNit0IxaV7UcFVFwXdiOjK0lUNoiDoQtxUYkHIQgqiAWmhiBJRawyJidG8N/O5yLlxfL48X2Ln4YXLzJt3Z+Z3zz33O+cMtldsb0Rfi+P7ALZz/ietAMaBVvw2IKB9PV9iEI/PHqZoT1B2jKWhbpRNPi7+WL9aBFxqFZD3XNs74JPv5nrvqZLjsw/TnriASyiK3T1EORT5z0Wj6/XTwpbl8nwSbDobnVjFYSmTZW8uRuNhVTfemiNluzQp4M2hQW1nf01x65Kkaribh/TJAbTFkID0g7ItIJNUjmLXD2q5pM2Aug24A7gBWAG+kbQIlAGMJI8aVLYLSZu27wdeBh4KyNTWbH8OvCVpNll/aHfYZdvJsbuSurZPAheBYwFZAWXI143AEeBt2x/Z3i+pSq7SNGj6fY/ts8C50NVOAKYxCtgS6AKPARdsT24Z9vrDZv2FiwPAs8BYwLQCOEEm6DzcpwPMAOfDTzWqpTewua19cA1YAC4Dv8U11SJYK2CP2j4pqbRdjAq0DXwBnADulDQDTAMHgeeB9R7YLM5fjGSm3HLh5kCruD4PPCDpQ0nLIT+lpG8lvQocDVhHTznCIeA+Sea5qawp0ORfvwPPSFqz3U46aVvRxyR9BpyOZ1S1SQI8AsD6vsZAqwD9WNKVpKVJyCU5zjuxs88Cq30yrrsBWO24SYsCzCUr9o0GW6JuSUvAlz2TBLgVgIXVqml5WhwiHGYxmcUetyGCASxfrZre9WWPhQfmcDsnks3JUwKbDGtpcPImA5N94DYAmJ5S0xY9PGjpYxK2PR4Rqa6jAD8AcFdz8pR27wnbNwHVDpVoKyZyHLglXEU1TV1oWp4UPjcFvCapinCY2y7imEX6tx94pWcTpVxgrml5SlYtgVO2z9k+EBGpG8fK9oPAJ8DtAZrV5Ol74KJt8cti2XTinEX6dgp4wvY88F3E/4PAvT3hNp0XwBuS1m0XzM01n+HHf11gAnh0QE5AjCuAK8DrEbXKWJ3rtvSu9SqOq8BX8fIyUrhu9Krn3lSrrwFPS1pvon7KYjmTZqbNMC/pEHAmrNKqbZgqgNNOb4VbHJN0yXbeRN1URAhs1yJSSpSR9JLtReCF7fj997YEvAOclvRjQJZNVaHT/Yq7WlX5pu3zUcjNAPuAZeDrsPy12tjG6vtC0q+DsqSw0grwQfTeKJUDVVNl8jboTulcLQdNHxj+8UknABv/SpIs+q+7M8bsHUi5wf9FBTyqr3kFKkJZ9pRQjTULeoSKTwF3LtPdWEKawNXw+apUoTzD1aU/Aa6E0m+dE0b0AAAAAElFTkSuQmCC' } as const;

/** The item itself, in JavaScript for Automation. Its actions run Briefy's own `stop` with no shell between. */
export const MENU_SCRIPT = String.raw`
ObjC.import('Cocoa');
ObjC.import('unistd');
function run(argv) {
  var o = JSON.parse(argv[0]);
  var app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  var item = $.NSStatusBar.systemStatusBar.statusItemWithLength($.NSVariableStatusItemLength);
  var markOf = function (b64) {
    var data = $.NSData.alloc.initWithBase64EncodedStringOptions(b64, 0);
    var img = $.NSImage.alloc.initWithData(data);
    img.size = $.NSMakeSize(img.size.width / 2, img.size.height / 2);
    return img;
  };
  var marks = { light: markOf(o.mark.light), dark: markOf(o.mark.dark) };
  var shown = '';
  var paint = function () {
    var name = item.button.effectiveAppearance.bestMatchFromAppearancesWithNames($([$.NSAppearanceNameAqua, $.NSAppearanceNameDarkAqua]));
    var look = name.js === $.NSAppearanceNameDarkAqua.js ? 'dark' : 'light';
    if (look === shown) return;
    shown = look;
    item.button.image = marks[look];
  };
  item.button.title = '';
  paint();
  item.button.toolTip = 'Briefy';
  var menu = $.NSMenu.alloc.init;
  menu.autoenablesItems = false;
  var status = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent('Briefy is running', null, '');
  status.enabled = false;
  menu.addItem(status);
  menu.addItem($.NSMenuItem.separatorItem);
  var state = { working: 0, waiting: 0, line: 'Briefy is running' };
  var read = function () {
    var text = $.NSString.stringWithContentsOfFileEncodingError(o.file, $.NSUTF8StringEncoding, null);
    if (text.isNil()) return;
    try { var s = JSON.parse(text.js); state = s; status.title = s.line; } catch (e) {}
  };
  var launch = function (c) {
    var t = $.NSTask.alloc.init;
    t.launchPath = c.file;
    t.arguments = c.args;
    t.launch;
    t.waitUntilExit;
    return t.terminationStatus;
  };
  var say = function (title, text) {
    var a = $.NSAlert.alloc.init;
    a.messageText = title;
    a.informativeText = text;
    a.addButtonWithTitle('OK');
    app.activateIgnoringOtherApps(true);
    a.runModal;
  };
  ObjC.registerSubclass({
    name: 'BriefyMenuTarget',
    methods: {
      'stopBriefy:': { types: ['void', ['id']], implementation: function () {
        read();
        var force = state.ask !== null && state.ask !== undefined;
        if (force) {
          var a = $.NSAlert.alloc.init;
          a.messageText = 'Stop Briefy?';
          a.informativeText = state.ask;
          a.addButtonWithTitle('Stop Briefy');
          a.addButtonWithTitle('Cancel');
          app.activateIgnoringOtherApps(true);
          if (a.runModal !== $.NSAlertFirstButtonReturn) return;
        }
        status.title = 'Stopping Briefy…';
        if (launch(force ? o.force : o.stop) !== 0) say('Briefy did not stop', 'Run briefy stop --force in a terminal.');
      } },
      'tick:': { types: ['void', ['id']], implementation: function () {
        if ($.getppid() !== o.pid) app.terminate(null);
        paint();
        read();
      } }
    }
  });
  var target = $.BriefyMenuTarget.alloc.init;
  var add = function (title, action) {
    var m = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title, action, '');
    m.target = target;
    menu.addItem(m);
  };
  add('Stop Briefy', 'stopBriefy:');
  item.menu = menu;
  read();
  $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(o.tickMs / 1000, target, 'tick:', $(), true);
  app.run;
}
`;

/** What the file holds: the counts, the status line and the question a stop asks. */
const written = (s: MenuState): string => JSON.stringify({ ...s, line: menuStatus(s), ask: stopQuestion(s) });

const exists = (file: string): Promise<boolean> => access(file).then(() => true, () => false);

export type MenuBar = { readonly stop: () => Promise<void> };

export type MenuBarOptions = {
  readonly home: string;
  /** What the daemon is doing now: read each tick. */
  readonly state: () => MenuState;
  /** Briefy's own `stop` and `stop --force` (`core/runtime.ts self`). */
  readonly stop: Command;
  readonly force: Command;
  readonly log: (line: string) => void;
  /** The child's start: a test's fake, or the real `spawn`. */
  readonly start?: (command: readonly string[]) => Item;
  readonly tickMs?: number;
};

/** The started item, as far as the keeper reads it. */
type Item = { readonly kill: () => unknown; readonly once: (event: 'exit', listener: (code: number | null) => void) => unknown };

const realStart = (command: readonly string[]): Item => {
  const [file, ...args] = command;
  const child = spawn(file ?? '', args, { stdio: 'ignore' });
  child.on('error', () => undefined);
  // The item is the person's, not this event loop's: it never holds the daemon open, and dies with it all the same.
  child.unref();
  return child;
};

/** **Keeps the item up while the daemon lives**: writes what it is doing each tick, starts the item where it is wanted
 *  and not hidden, takes it down when `menu-bar.off` appears, and kills it and its file on stop. */
export const keepMenuBar = (o: MenuBarOptions): MenuBar => {
  const file = join(o.home, MENU_FILE);
  const off = join(o.home, MENU_OFF);
  const tickMs = o.tickMs ?? MENU_TICK_MS;
  const start = o.start ?? realStart;
  let child: Item | null = null;
  let starts = 0;
  let last = '';
  let stopped = false;
  const tick = async (): Promise<void> => {
    const now = written(o.state());
    if (now !== last) {
      last = now;
      await writeFile(`${file}.new`, now).then(() => rename(`${file}.new`, file)).catch(() => undefined);
    }
    const hidden = await exists(off);
    if (stopped) return;
    if (hidden && child !== null) {
      child.kill();
      child = null;
    }
    if (hidden || child !== null || starts >= MAX_STARTS) return;
    starts += 1;
    const c = start(menuCommand({ pid: process.pid, file, off, stop: o.stop, force: o.force, tickMs }));
    child = c;
    c.once('exit', (code) => {
      if (child === c) child = null;
      if (code !== 0 && code !== null) o.log(`the menu bar item quit (${String(code)})${starts >= MAX_STARTS ? '; not started again in this daemon' : ''}`);
    });
  };
  void tick();
  const timer = setInterval(() => { void tick(); }, tickMs);
  timer.unref();
  return {
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      child?.kill();
      child = null;
      await rm(file, { force: true });
    },
  };
};

/** `briefy menu on` / `briefy menu off`: the icon back, or hidden, within a tick of the running daemon. */
export const menuVerb = async (word: string | undefined, home: string): Promise<{ readonly ok: boolean; readonly said: string }> => {
  const off = join(home, MENU_OFF);
  if (word === 'on') {
    await rm(off, { force: true });
    return { ok: true, said: 'the Briefy icon shows in the menu bar again (macOS, within a few seconds of a running daemon)\n' };
  }
  if (word === 'off') {
    await writeFile(off, '');
    return { ok: true, said: `the Briefy icon is hidden; briefy menu on brings it back (${off})\n` };
  }
  return { ok: false, said: 'usage: briefy menu on|off\n' };
};

/** **The daemon's item**, where it is wanted (`menuWanted`): its state from the tasks held and the cards open, and
 *  Briefy's own `stop` for its button. Null elsewhere. */
export const menuFor = (o: { readonly home: string; readonly log: (line: string) => void; readonly held: () => readonly { readonly doing: string }[]; readonly cards: () => number; readonly answer: string; readonly chats?: () => number }): MenuBar | null =>
  menuWanted({ platform: process.platform, home: o.home })
    ? keepMenuBar({ home: o.home, log: o.log, stop: self('stop'), force: self('stop', ['--force']), state: () => ({ working: o.held().filter((t) => t.doing !== o.answer).length, waiting: o.cards(), chatting: o.chats?.() ?? 0 }) })
    : null;

/** **The chat turns open**, from the bus's own turn events: a chat or news turn opens at `turn.started` and closes at its
 *  `turn.done` or `turn.error`, by repo and turn id (turn ids repeat across repos). */
export const openChats = (subscribe: (l: (e: Stamped) => void) => unknown): (() => number) => {
  const open = new Set<string>();
  subscribe((e) => {
    if (e.type === 'turn.started' && (e.kind === 'chat' || e.kind === 'event')) open.add(`${e.repo ?? ''}:${e.turnId}`);
    if (e.type === 'turn.done' || e.type === 'turn.error') open.delete(`${e.repo ?? ''}:${e.turnId}`);
  });
  return () => open.size;
};
