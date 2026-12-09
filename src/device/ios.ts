// The iPhone simulator's hands (T22): `idb` for what touches the screen — a tap, a swipe, text, a key, the
// accessibility tree — through the door (`idb.ts`: the companion's socket, or the CLI), and `simctl` for what
// the simulator does around an app — launch, terminate, install, open a URL. Nothing here sleeps: a wait is
// the tree read again until the signal (`hands.ts`). The Mac's mouse is never used — a tap goes to the
// simulator by the same door the tester's finger would, whether its window is in front, behind, or on another
// desktop. A crash is read from the report the simulator writes beside the Mac's own.
import { existsSync, readdirSync, readFileSync, statSync, watch } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import type { Shell } from './channel.js';
import { BACKSPACE, KEYS, type IdbDoor } from './idb.js';
import { keyCode, viaFile, type Platform } from './platform.js';
import type { Node } from './tree.js';

/** The nested tree `idb ui describe-all --nested` answers: a node's type, label and value, its frame in points,
 *  whether it is enabled, and its children. */
const axNode: z.ZodType<AxNode> = z.lazy(() =>
  z.object({ type: z.string().nullable(), AXLabel: z.string().nullable(), AXValue: z.string().nullable(), AXUniqueId: z.string().nullable().optional(), enabled: z.boolean(), frame: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }), children: z.array(axNode).optional() }),
);
type AxNode = { readonly type: string | null; readonly AXLabel: string | null; readonly AXValue: string | null; readonly AXUniqueId?: string | null | undefined; readonly enabled: boolean; readonly frame: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }; readonly children?: readonly AxNode[] | undefined };

/** An element's type as `idb` names it → the role the tree lists it under (the mirror's words). A
 *  `GenericElement` with a label is an `element`: what a React Native pressable with no role comes out as, and
 *  a tab bar's tabs — acted on like a button, said as what it is. */
const ROLE: Readonly<Record<string, string>> = { Application: 'application', Window: 'window', Button: 'button', TextField: 'textbox', SecureTextField: 'textbox', SearchField: 'textbox', TextView: 'textbox', StaticText: 'text', Heading: 'heading', Image: 'image', Link: 'link', Switch: 'switch', Toggle: 'switch', Slider: 'slider', Tab: 'tab', TabBar: 'group', Cell: 'cell', Table: 'group', CollectionView: 'group', ScrollView: 'group', Group: 'group', Other: 'other', Alert: 'dialog', Sheet: 'dialog', Keyboard: 'keyboard', Key: 'key', NavigationBar: 'group', Toolbar: 'group', PageIndicator: 'other', SegmentedControl: 'group', Picker: 'listbox', PickerWheel: 'listbox', MenuItem: 'menuitem', Stepper: 'group', ProgressIndicator: 'progressbar', ActivityIndicator: 'progressbar', Map: 'other', WebView: 'group', GenericElement: 'element' };

/** One `idb` element as a node: an element `idb` does not type is `other`; a Heading is what
 *  `accessibilityRole="header"` becomes. */
const nodeOf = (n: AxNode): Node => {
  const id = n.AXUniqueId ?? null;
  const value = n.AXValue ?? null;
  return { role: ROLE[n.type ?? ''] ?? 'other', name: (n.AXLabel ?? '').trim(), box: { x: n.frame.x, y: n.frame.y, w: n.frame.width, h: n.frame.height }, ...(id === null ? {} : { id }), ...(value === null ? {} : { value }), ...(n.enabled ? {} : { disabled: true }) };
};

/** The tree, flat and top to bottom. */
const flatten = (n: AxNode, out: Node[]): void => {
  out.push(nodeOf(n));
  for (const c of n.children ?? []) flatten(c, out);
};

const SIMCTL = ['xcrun', 'simctl'] as const;

/** The acts and the app control, on one simulator. */
export const iosOn = (sh: Shell, udid: string, door: IdbDoor): Platform => {
  const simctl = (args: readonly string[]): Promise<Result<string, string>> => sh(SIMCTL[0], [SIMCTL[1], ...args]);
  return {
    tree: async () => {
      const said = await door.tree();
      if (!said.ok) return said;
      let raw: unknown;
      try {
        raw = JSON.parse(said.value);
      } catch {
        return err('device: the accessibility tree was not JSON');
      }
      const root = axNode.safeParse(Array.isArray(raw) ? raw[0] : raw);
      if (!root.success) return err('device: the accessibility tree was not in the shape idb describes');
      const out: Node[] = [];
      flatten(root.data, out);
      return ok(out);
    },
    tap: door.tap,
    swipe: door.swipe,
    text: door.text,
    key: (name) => {
      const code = keyCode(KEYS, name);
      return code.ok ? door.keys([Number(code.value)]) : Promise.resolve(code);
    },
    clear: (n) => door.keys(Array.from({ length: n }, () => BACKSPACE)),
    hideKeyboard: () => Promise.resolve(err('device: iOS has no one key that puts the keyboard away')),
    button: door.button,
    launch: (app) => simctl(['launch', udid, app]),
    terminate: (app) => simctl(['terminate', udid, app]),
    install: (path) => simctl(['install', udid, path]),
    openUrl: (url) => simctl(['openurl', udid, url]),
    screenshot: async () => {
      const shot = await door.screenshot();
      return shot.ok ? shot : viaFile((file) => simctl(['io', udid, 'screenshot', file]));
    },
    running: async (app) => {
      const listed = await door.apps();
      return listed.ok ? ok(listed.value.some((a) => a.id === app && a.running)) : listed;
    },
    front: async () => {
      const said = await door.tree();
      if (!said.ok) return said;
      const root = z.array(z.object({ AXLabel: z.string().nullable() })).safeParse(JSON.parse(said.value));
      const label = root.success ? (root.data[0]?.AXLabel ?? '') : '';
      const listed = await door.apps();
      if (!listed.ok) return listed;
      // The tree names the app by its display name ("Briefy Fixture"), the app list by its bundle name
      // ("BriefyFixture"): the same words, spaced and cased as each likes — compared without either.
      const same = (a: string, b: string): boolean => a.replaceAll(/\s+/gu, '').toLowerCase() === b.replaceAll(/\s+/gu, '').toLowerCase();
      const found = listed.value.find((a) => same(a.name, label) && a.running) ?? listed.value.find((a) => same(a.name, label));
      return found === undefined ? err(`device: no app called "${label}" is installed — say which app, by its bundle id`) : ok(found.id);
    },
    crash: (app, sinceMs) => crashReported(app, sinceMs, REPORT_WITHIN_MS),
  };
};

const REPORTS = join(homedir(), 'Library', 'Logs', 'DiagnosticReports');
/** The simulator writes the report a moment after the process is gone — 2.5 s on this Mac at rest, longer
 *  under load; the directory is watched for it that long, an event, never a sleep. */
const REPORT_WITHIN_MS = 10_000;
const EXCEPTION = /"exception"\s*:\s*\{[^}]*"type"\s*:\s*"([^"]+)"[^}]*\}/u;
const SIGNAL = /"signal"\s*:\s*"([^"]+)"/u;

/** The simulator writes a crash report beside the Mac's own: the newest since `sinceMs` that names the app,
 *  read for its exception type and signal — the one line a report quotes. */
const crashReport = (app: string, sinceMs: number): string | null => {
  const names = existsSync(REPORTS) ? readdirSync(REPORTS).filter((n) => n.endsWith('.ips')) : [];
  const fresh = names.map((n) => ({ path: join(REPORTS, n), at: statSync(join(REPORTS, n)).mtimeMs })).filter((f) => f.at >= sinceMs).sort((a, b) => b.at - a.at);
  for (const f of fresh) {
    const text = readFileSync(f.path, 'utf8');
    // The report is written in pieces: one that names the app but has no exception yet is not read, it is
    // watched for (`crashReported`).
    const type = text.includes(app) ? EXCEPTION.exec(text)?.[1] : undefined;
    if (type === undefined) continue;
    const signal = SIGNAL.exec(text)?.[1];
    return `the app crashed: ${type}${signal === undefined ? '' : ` (${signal})`}`;
  }
  return null;
};

/** The report now, or when the directory gains it within `withinMs`, or null. */
export const crashReported = (app: string, sinceMs: number, withinMs: number): Promise<string | null> =>
  new Promise((resolve) => {
    const now = crashReport(app, sinceMs);
    if (now !== null || !existsSync(REPORTS)) {
      resolve(now);
      return;
    }
    const watcher = watch(REPORTS, () => {
      const found = crashReport(app, sinceMs);
      if (found === null) return;
      clearTimeout(timer);
      watcher.close();
      resolve(found);
    });
    const timer = setTimeout(() => {
      watcher.close();
      resolve(crashReport(app, sinceMs));
    }, withinMs);
  });
