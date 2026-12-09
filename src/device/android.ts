// The Android emulator's hands (T22): `adb` for what touches the screen and runs an app — `input tap`, `input
// swipe`, `input text`, `input keyevent`, `am start`, `am force-stop`, `install`, `screencap` — and the tree
// from an accessibility service: Artemis's helper (Apache-2; it reads the layout without taking the UiAutomation
// connection, so nothing else on the device is fought) over a port `adb forward` opens, or, when the helper was
// refused, `uiautomator dump` — the same XML either way, one parser. The crash buffer (`logcat -b crash`) is
// cleared when the hands open and read when a step fails: a FATAL EXCEPTION there is the goal's why.
import { err, ok, type Result } from '../core/result.js';
import type { Shell } from './channel.js';
import type { Platform } from './platform.js';
import { keyCode, viaFile } from './platform.js';
import type { Node } from './tree.js';

/** Android's classes → the roles the tree lists (the mirror's words). A clickable view with a name is a button
 *  whatever its class — a React Native `Pressable` is a `ViewGroup`. */
const ROLE: Readonly<Record<string, string>> = { 'android.widget.Button': 'button', 'android.widget.ImageButton': 'button', 'android.widget.EditText': 'textbox', 'android.widget.AutoCompleteTextView': 'textbox', 'android.widget.TextView': 'text', 'android.widget.CheckBox': 'checkbox', 'android.widget.Switch': 'switch', 'android.widget.ToggleButton': 'switch', 'android.widget.RadioButton': 'radio', 'android.widget.ImageView': 'image', 'android.widget.SeekBar': 'slider', 'android.widget.ProgressBar': 'progressbar', 'android.widget.Spinner': 'listbox', 'android.widget.ListView': 'group', 'android.widget.ScrollView': 'group', 'android.widget.FrameLayout': 'group', 'android.widget.LinearLayout': 'group', 'android.widget.RelativeLayout': 'group', 'android.view.ViewGroup': 'group', 'android.view.View': 'other', 'android.webkit.WebView': 'group', 'android.widget.TabWidget': 'group', 'android.widget.HorizontalScrollView': 'group', 'android.inputmethodservice.SoftInputWindow': 'keyboard' };

/** A node's start — self-closing or not — or its end: the hierarchy nests, and a pressable with no words of its
 *  own is named by the words inside it. */
const NODE = /<node\b([^>]*?)(\/?)>|<\/node>/gu;
// A name starts where its run does (row 41): from inside a long one with no `="` after, it was read again from each.
const ATTR = /(?<![\w-])([\w-]+)="([^"]*)"/gu;
const BOUNDS = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/u;

const unescape = (s: string): string => s.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

type Attrs = ReadonlyMap<string, string>;
const attrsOf = (text: string): Attrs => new Map([...text.matchAll(ATTR)].map((m) => [m[1] ?? '', unescape(m[2] ?? '')]));
const flag = (a: Attrs, name: string): boolean => a.get(name) === 'true';

type Named = { readonly text: string; readonly desc: string };

/** A clickable text, a clickable view with a description, or a clickable group — a React Native `Pressable`,
 *  named by its own words or the words inside it — is a button. */
const pressable = (a: Attrs, byClass: string, named: Named): boolean => flag(a, 'clickable') && (byClass === 'text' || byClass === 'group' || (byClass === 'other' && named.desc !== ''));

/** The role by class, flag and package: the keyboard's views are keys, an alert's panel a `dialog`, a field by
 *  its class or its `editable`, a heading by its flag; else the class's role, a clickable one a button. */
const SPECIAL = (a: Attrs, cls: string): string | null => {
  if (IME.test(a.get('package') ?? '')) return 'key';
  if ((a.get('resource-id') ?? '').endsWith('id/parentPanel')) return 'dialog';
  if (cls.endsWith('EditText') || flag(a, 'editable')) return 'textbox';
  return flag(a, 'heading') ? 'heading' : null;
};
const roleOf = (a: Attrs, named: Named): string => {
  const cls = a.get('class') ?? '';
  const special = SPECIAL(a, cls);
  if (special !== null) return special;
  const byClass = ROLE[cls] ?? (flag(a, 'clickable') ? 'button' : 'other');
  return pressable(a, byClass, named) ? 'button' : byClass;
};

/** The name: a field's description or hint, anything else's description or text. */
const nameOf = (role: string, a: Attrs, named: Named): string => (role === 'textbox' ? named.desc || (a.get('hint') ?? '') : named.desc || named.text).trim();

/** What a node holds and whether it can be used: a field's words, a checkable's state, a disabled one. */
const stateOf = (a: Attrs, role: string, named: Named): Pick<Node, 'value' | 'checked' | 'disabled'> => ({
  ...(role === 'textbox' && named.text !== '' ? { value: named.text } : {}),
  ...(flag(a, 'checkable') ? { checked: flag(a, 'checked') } : {}),
  ...(a.get('enabled') === 'false' ? { disabled: true } : {}),
});

/** One `<node …>` of the hierarchy XML → a node: the helper's XML and `uiautomator dump`'s alike. */
const nodeOf = (attrs: string): Node | null => {
  const a = attrsOf(attrs);
  const b = BOUNDS.exec(a.get('bounds') ?? '');
  if (b === null) return null;
  const [x1, y1, x2, y2] = [Number(b[1]), Number(b[2]), Number(b[3]), Number(b[4])];
  const named = { text: a.get('text') ?? '', desc: a.get('content-desc') ?? '' };
  const role = roleOf(a, named);
  const id = a.get('resource-id') ?? '';
  return { role, name: nameOf(role, a, named), box: { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }, ...(id === '' ? {} : { id }), ...stateOf(a, role, named) };
};

/** A parsed node with its parent's index, for the naming of a pressable by its children. */
type Placed = { readonly node: Node; readonly parent: number; readonly visible: boolean };

const placed = (xml: string): readonly Placed[] => {
  const out: Placed[] = [];
  const open: number[] = [];
  for (const m of xml.matchAll(NODE)) {
    if (m[0] === '</node>') {
      open.pop();
      continue;
    }
    const node = nodeOf(m[1] ?? '');
    if (node === null) continue;
    out.push({ node, parent: open.at(-1) ?? -1, visible: !(m[1] ?? '').includes('visible-to-user="false"') });
    if (m[2] !== '/') open.push(out.length - 1);
  }
  return out;
};

/** The first words inside a node: what a React Native pressable is called when its label is its child text. */
const wordsWithin = (all: readonly Placed[], at: number): string => {
  const inside = (i: number): boolean => { let p = all[i]?.parent ?? -1; while (p !== -1) { if (p === at) return true; p = all[p]?.parent ?? -1; } return false; };
  return all.find((x, i) => i > at && inside(i) && x.node.role === 'text' && x.node.name !== '')?.node.name ?? '';
};

const PACKAGE = /package="([^"]*)"/u;
/** The keyboard's own package: its views are keys, and one `keyboard` node says it is up. */
const IME = /inputmethod|keyboard/iu;

/** The hierarchy XML as nodes, top to bottom, the invisible left out; a nameless button named by its words;
 *  the app in front first, as an `application` node named by the package the hierarchy belongs to — what a
 *  `screen` fact and the settle read, the way iOS lists it. */
export const nodesOfXml = (xml: string): readonly Node[] => {
  const all = placed(xml);
  const first = all[0];
  const app = PACKAGE.exec(xml)?.[1] ?? '';
  const root: Node[] = first === undefined ? [] : [{ role: 'application', name: app, box: first.node.box }];
  const keyboard = all.find((x) => x.node.role === 'key');
  const up: Node[] = keyboard === undefined ? [] : [{ role: 'keyboard', name: '', box: keyboard.node.box }];
  return [...root, ...up, ...all.flatMap((x, i) => {
    if (!x.visible) return [];
    if (x.node.role === 'button' && x.node.name === '') return [{ ...x.node, name: wordsWithin(all, i) }];
    return [x.node];
  })];
};

/** Android key names a step may say → `input keyevent` codes. */
const KEYS: Readonly<Record<string, string>> = { enter: 'KEYCODE_ENTER', return: 'KEYCODE_ENTER', escape: 'KEYCODE_ESCAPE', back: 'KEYCODE_BACK', backspace: 'KEYCODE_DEL', delete: 'KEYCODE_DEL', tab: 'KEYCODE_TAB', space: 'KEYCODE_SPACE', home: 'KEYCODE_HOME' };

/** Where the tree comes from: the helper's port on this Mac, or `uiautomator dump`. */
export type TreeSource = { readonly kind: 'helper'; readonly port: number; readonly token: string } | { readonly kind: 'dump' };

const DUMP_PATH = '/sdcard/briefy-tree.xml';
const SHOT_PATH = '/sdcard/briefy-screen.png';
const FATAL = /FATAL EXCEPTION[^\n]*\n(?:[^\n]*\n){0,3}/u;
const TOP_ACTIVITY = /(?:topResumedActivity|mResumedActivity)[^\n]*?\s([\w.]+)\/[\w.$]+/u;

/** `input text` takes no spaces: `%s` is one. */
const forInput = (s: string): string => s.replaceAll(' ', '%s');

const helperXml = async (port: number, token: string): Promise<Result<string, string>> => {
  try {
    const res = await fetch(`http://127.0.0.1:${String(port)}/dump_xml?token=${encodeURIComponent(token)}`);
    return res.ok ? ok(await res.text()) : err(`device: the accessibility helper answered ${String(res.status)}`);
  } catch (e: unknown) {
    return err(`device: the accessibility helper did not answer — ${e instanceof Error ? e.message : String(e)}`);
  }
};

/** The acts and the app control, on one emulator or device. */
export const androidOn = (sh: Shell, serial: string, adb: string, source: TreeSource): Platform => {
  const run = (args: readonly string[]): Promise<Result<string, string>> => sh(adb, ['-s', serial, ...args]);
  const input = (args: readonly string[]): Promise<Result<string, string>> => run(['shell', 'input', ...args]);
  const dumpXml = async (): Promise<Result<string, string>> => {
    const dumped = await run(['shell', 'uiautomator', 'dump', DUMP_PATH]);
    return dumped.ok ? run(['shell', 'cat', DUMP_PATH]) : dumped;
  };
  return {
    tree: async () => {
      const xml = source.kind === 'helper' ? await helperXml(source.port, source.token) : await dumpXml();
      return xml.ok ? ok(nodesOfXml(xml.value)) : xml;
    },
    tap: (p) => input(['tap', String(p.x), String(p.y)]),
    swipe: (from, to) => input(['swipe', String(from.x), String(from.y), String(to.x), String(to.y)]),
    text: (s) => input(['text', forInput(s)]),
    key: (name) => {
      const code = keyCode(KEYS, name);
      return code.ok ? input(['keyevent', code.value]) : Promise.resolve(code);
    },
    hideKeyboard: () => input(['keyevent', 'KEYCODE_BACK']),
    clear: (n) => input(['keyevent', 'KEYCODE_MOVE_END', ...Array.from({ length: n }, () => 'KEYCODE_DEL')]),
    button: (name) => input(['keyevent', `KEYCODE_${name.toUpperCase()}`]),
    launch: async (app) => {
      // `am start -W` returns once the activity is displayed — `monkey` returns before the app is in front, and a
      // tree read then is the launcher's, still for a while, mistaken for the app's screen.
      const resolved = await run(['shell', 'cmd', 'package', 'resolve-activity', '--brief', app]);
      const component = resolved.ok ? (resolved.value.trim().split('\n').at(-1) ?? '') : '';
      if (!resolved.ok || !component.includes('/')) return err(`device: no launchable activity in ${app} — ${resolved.ok ? resolved.value.trim() : resolved.error}`);
      return run(['shell', 'am', 'start', '-W', '-n', component]);
    },
    terminate: (app) => run(['shell', 'am', 'force-stop', app]),
    install: (path) => run(['install', '-r', path]),
    openUrl: (url) => run(['shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', url]),
    screenshot: () =>
      viaFile(async (file) => {
        const took = await run(['shell', 'screencap', '-p', SHOT_PATH]);
        return took.ok ? run(['pull', SHOT_PATH, file]) : took;
      }),
    running: async (app) => {
      const said = await run(['shell', 'pidof', app]);
      return ok(said.ok && said.value.trim() !== '');
    },
    front: async () => {
      const said = await run(['shell', 'dumpsys', 'activity', 'activities']);
      if (!said.ok) return said;
      const top = TOP_ACTIVITY.exec(said.value)?.[1];
      return top === undefined ? err('device: could not tell which app is in front — say which, by its package') : ok(top);
    },
    crash: async (app) => {
      const said = await run(['logcat', '-b', 'crash', '-d', '-v', 'brief']);
      if (!said.ok || !said.value.includes(`Process: ${app}`)) return null;
      const fatal = FATAL.exec(said.value)?.[0] ?? '';
      const reason = fatal.split('\n').map((l) => l.replace(/^[A-Z]\/[^:]+:\s*/u, '').trim()).find((l) => l.includes('Exception') || l.includes('Error')) ?? 'the app crashed';
      return reason;
    },
  };
};

/** Cleared when the hands open, so what `crash` reads is this goal's. */
export const clearCrashes = (sh: Shell, serial: string, adb: string): Promise<Result<string, string>> => sh(adb, ['-s', serial, 'logcat', '-b', 'crash', '-c']);
