// The settings dialog's calls. `settings.get` reads every setting the client does not already hold (`settings-view.ts`);
// `settings.set` runs one settings line through the command table, or keeps one setting (`core/setting.ts`), with no turn
// in the conversation (`Front.settings`). `ownwork.set` is answered for the user's own terminal alone.
//
// **Only the dialog's own choices** pass `settings.set`: a line that opens a card, prints a link or reads a list is typed
// into the conversation by the dialog (`ui/settings-model.ts`). None of these is on the relay's list (`core/relay.ts
// RELAY_METHODS`): a phone asks `/settings` as a line and reads it as text.
import { chatgptHandlers } from './chatgpt-handlers.js';
import { commandOptionHandlers } from './command-options.js';
import { commandPreviewHandlers } from './command-preview.js';
import { settingsSetParams } from '../core/rpc.js';
import { keepSetting } from '../core/config.js';
import { OWN_WORK_HERE } from '../core/own-work.js';
import { asYouIn } from '../providers/index.js';
import { EVERY, ownWorkParams, type SettingPatch } from '../core/setting.js';
import { memoryIdOf } from '../memory/rules.js';
import { err, ok, type Result } from '../core/result.js';
import { taking, type Handler } from './taking.js';
import type { Booted } from './boot.js';
import { readSettings } from './settings-view.js';

/** The commands a choice in the dialog runs, and nothing else — `/model` for a server of yours typed in its row (task row
 *  127), whose answer the row says. */
export const QUIET: ReadonlySet<string> = new Set(['/effort', '/review', '/github', '/suggest', '/theme', '/marks', '/settings', '/browser', '/learn', '/model', '/codex-login', '/update']);
/** A rule the rules tab sets back to Briefy's default, by its id: forgotten by the one curator, with no line in the chat. */
const FORGET = /^\/forget\s+(\S+)$/u;

/** A setting kept, then said on the bus: an open dialog reads its values again only when told that one moved. */
const keptSaid = async (bus: Booted['bus'], scope: string, setting: SettingPatch): Promise<Result<string, string>> => {
  const kept = await keepSetting(scope, setting);
  if (!kept.ok) return kept;
  bus.emit({ type: 'settings.changed', what: '/settings' });
  return ok('');
};

export const settingsHandlers = (b: Pick<Booted, 'bus' | 'folder' | 'repo' | 'store' | 'tasks' | 'front' | 'curator'>): readonly (readonly [string, Handler])[] => [
  ...commandOptionHandlers(b),
  ...commandPreviewHandlers(b),
  // Briefy's own ChatGPT plan (task row 106): its account, kept, signed out — the tokens stay in the daemon.
  ...chatgptHandlers(b),
  ['settings.get', async (_params, _signal, who) => ok(await readSettings({ setsOwnWork: await who?.() === 'here', chat: asYouIn(b.front.candidate), cwd: b.folder, repo: b.repo, store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet }))],
  ['ownwork.set', taking(ownWorkParams, 'ownwork.set needs {own: sandbox|open|null, here?}', async (p, who) => (await who?.() === 'here' ? b.front.settings.ownWork(p) : err(OWN_WORK_HERE)))],
  ['settings.set', taking(settingsSetParams, 'settings.set needs {line} or {setting}', (p) => {
    if (!('line' in p)) return 'setting' in p ? keptSaid(b.bus, p.here && b.repo !== '' ? b.repo : EVERY, p.setting) : b.tasks.setEffort(p.effort, { askFast: false }).then((said) => { b.bus.emit({ type: 'settings.changed', what: '/effort' }); return ok(said); });
    const forgot = memoryIdOf(FORGET.exec(p.line.trim())?.[1] ?? '');
    if (forgot !== null) return b.curator.forget(forgot, { quiet: true, by: 'user' });
    const [name = ''] = p.line.trim().split(/\s+/u);
    return QUIET.has(name) ? b.front.settings.line(p.line) : err(`${name} is not a choice the settings dialog makes — type it in the composer`);
  })],
];
