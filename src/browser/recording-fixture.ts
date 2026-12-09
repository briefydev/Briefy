// A recording by hand, for the tests of what reads one (T7): the fixture list app's first screen as the
// recorder serialises it — ids given by hand, named here — and the events that change it, in rrweb's shape.
import { TAG, type RecordedEvent } from './protocol.js';

/** The nodes of the first screen, by the id the recorder would give each in document order. */
export const ID = { document: 1, html: 2, head: 3, title: 4, titleText: 5, body: 6, main: 7, h1: 8, h1Text: 9, nav: 10, home: 11, homeText: 12, settings: 13, settingsText: 14, panelHome: 15, label: 16, labelText: 17, field: 18, gap: 19, add: 20, addText: 21, list: 22, panelSettings: 23, h2: 24, h2Text: 25, themeLabel: 26, themeText: 27, theme: 28, light: 29, lightText: 30, dark: 31, darkText: 32, save: 33, saveText: 34, saved: 35, script: 36, scriptText: 37, item: 40, itemText: 41, savedText: 42 } as const;
/** The clock of the recording: when each thing happened. */
const T = { meta: 999, snapshot: 1000, loaded: 1050, typed1: 1100, typed2: 1150, typed3: 1200, added: 1300, listed: 1310, shot: 1400, quiet: 1900, settings: 2000, routed: 2005, swapped: 2010, still: 2600, theme: 3000, chosen: 3010, calm: 3600, saved: 4000, fetched: 4100, said: 4200, warned: 4300, done: 4800, later: 2000 } as const;

/** A node as the recorder serialises one. */
export const el = (id: number, tagName: string, attributes: Record<string, unknown>, childNodes: unknown[] = []): unknown => ({ type: 2, id, tagName, attributes, childNodes });
export const text = (id: number, textContent: string): unknown => ({ type: 3, id, textContent });

/** The list app's first screen: `List`, a nav, the home panel with its field, its button and its list, the
 *  settings panel hidden with its select and its button, and a script nobody reads. */
export const snapshot = (timestamp: number = T.snapshot): RecordedEvent => ({
  type: 2,
  timestamp,
  data: {
    node: {
      type: 0,
      id: ID.document,
      childNodes: [
        el(ID.html, 'html', {}, [
          el(ID.head, 'head', {}, [el(ID.title, 'title', {}, [text(ID.titleText, 'List — fixture')])]),
          el(ID.body, 'body', {}, [
            el(ID.main, 'main', {}, [
              el(ID.h1, 'h1', { id: 'title' }, [text(ID.h1Text, 'List')]),
              el(ID.nav, 'nav', { 'aria-label': 'Site' }, [el(ID.home, 'a', { href: '/list' }, [text(ID.homeText, 'Home')]), el(ID.settings, 'a', { href: '/list/settings' }, [text(ID.settingsText, 'Settings')])]),
              el(ID.panelHome, 'section', { id: 'panel-home' }, [
                el(ID.label, 'label', {}, [text(ID.labelText, 'New item '), el(ID.field, 'input', { id: 'new', value: '' })]),
                text(ID.gap, ' '),
                el(ID.add, 'button', { type: 'button', id: 'add' }, [text(ID.addText, 'Add')]),
                el(ID.list, 'ul', { id: 'list', 'aria-label': 'Items' }),
              ]),
              el(ID.panelSettings, 'section', { id: 'panel-settings', hidden: '' }, [
                el(ID.h2, 'h2', {}, [text(ID.h2Text, 'Settings')]),
                el(ID.themeLabel, 'label', {}, [text(ID.themeText, 'Theme '), el(ID.theme, 'select', { id: 'theme' }, [el(ID.light, 'option', {}, [text(ID.lightText, 'Light')]), el(ID.dark, 'option', {}, [text(ID.darkText, 'Dark')])])]),
                el(ID.save, 'button', { type: 'button', id: 'save' }, [text(ID.saveText, 'Save')]),
                el(ID.saved, 'p', { id: 'saved' }),
              ]),
            ]),
            el(ID.script, 'script', {}, [text(ID.scriptText, 'window.counts = {}')]),
          ]),
        ]),
      ],
    },
  },
});

export const meta = (href: string, timestamp: number = T.meta): RecordedEvent => ({ type: 4, data: { href, width: 1280, height: 720 }, timestamp });
export const incremental = (data: unknown, timestamp: number = T.later): RecordedEvent => ({ type: 3, data, timestamp });
export const click = (id: number, timestamp: number = T.later): RecordedEvent => incremental({ source: 2, type: 2, id, x: 1, y: 2 }, timestamp);
export const input = (id: number, value: string, timestamp: number = T.later): RecordedEvent => incremental({ source: 5, id, text: value, isChecked: false }, timestamp);
export const mutation = (m: { readonly texts?: unknown[]; readonly attributes?: unknown[]; readonly removes?: unknown[]; readonly adds?: unknown[] }, timestamp: number = T.later): RecordedEvent => incremental({ source: 0, texts: [], attributes: [], removes: [], adds: [], ...m }, timestamp);
export const factEvent = (fact: unknown, timestamp: number = T.later): RecordedEvent => ({ type: 5, data: { tag: TAG.fact, payload: fact }, timestamp });
const shotEvent = (data: string, timestamp: number = T.later): RecordedEvent => ({ type: 5, data: { tag: TAG.shot, payload: data }, timestamp });
/** The page quiet: the fact that settles a moment. */
const idle = (timestamp: number): RecordedEvent => factEvent({ kind: 'idle', data: { ms: 500 } }, timestamp);

/** The list app browsed as E101 records it: an item added, the settings opened, a theme saved. */
export const browsed = (): readonly RecordedEvent[] => [
  meta('http://127.0.0.1:5173/list'),
  snapshot(),
  idle(T.loaded),
  input(ID.field, 'B', T.typed1),
  input(ID.field, 'Bu', T.typed2),
  input(ID.field, 'Buy milk', T.typed3),
  click(ID.add, T.added),
  mutation({ adds: [{ parentId: ID.list, nextId: null, node: el(ID.item, 'li', {}) }, { parentId: ID.item, nextId: null, node: text(ID.itemText, 'Buy milk') }], attributes: [{ id: ID.field, attributes: { value: '' } }] }, T.listed),
  shotEvent('shot-1', T.shot),
  idle(T.quiet),
  click(ID.settings, T.settings),
  factEvent({ kind: 'route', data: { url: 'http://127.0.0.1:5173/list/settings' } }, T.routed),
  mutation({ attributes: [{ id: ID.panelHome, attributes: { hidden: '' } }, { id: ID.panelSettings, attributes: { hidden: null } }] }, T.swapped),
  idle(T.still),
  click(ID.theme, T.theme),
  input(ID.theme, 'Dark', T.chosen),
  idle(T.calm),
  click(ID.save, T.saved),
  factEvent({ kind: 'network', data: { url: 'http://127.0.0.1:5173/api/save', status: 200, method: 'GET', type: 'json' } }, T.fetched),
  mutation({ adds: [{ parentId: ID.saved, nextId: null, node: text(ID.savedText, 'Saved: Dark') }] }, T.said),
  factEvent({ kind: 'console', data: { level: 'warn', text: 'saved twice' } }, T.warned),
  idle(T.done),
];
