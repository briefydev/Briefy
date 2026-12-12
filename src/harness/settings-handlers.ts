// The settings dialog's two calls (2026-10-01), in a file of their own because `handlers.ts` is at the 300-line rule:
// `settings.get` reads every setting the client does not already hold (`settings-view.ts`), and `settings.set` runs
// one settings line — `/effort low`, `/marks symbols` — through the command table a typed line goes through, or keeps
// one rule the dialog makes through the curator a typed one goes through (`dialogRule`, task row 97), with no turn on the
// bus (`Front.settings`). The same code answers, so the dialog and the composer cannot disagree (R7); the line just
// never becomes a turn in the conversation, and never waits in the queue behind a reply still streaming.
//
// **Only the dialog's own choices** pass `settings.set`. The door is quiet by design, so it is not a second way to run
// any command: a line that opens a card, prints a link or reads a list — `/linear connect`, `/login`, `/context` — is
// typed into the conversation by the dialog where its answer can be read (`ui/settings-model.ts`). Neither call is on
// the relay's list (`core/relay.ts RELAY_METHODS`): a phone asks `/settings` as a line and reads it as text.
import { chatgptHandlers } from './chatgpt-handlers.js';
import { commandOptionHandlers } from './command-options.js';
import { commandPreviewHandlers } from './command-preview.js';
import { settingsSetParams } from '../core/rpc.js';
import { preferenceOf } from '../core/prefer.js';
import { limitOfRule } from '../core/limits.js';
import { liftOf, memoryIdOf } from '../memory/rules.js';
import { memoryLine, proposeLine } from '../memory/keep.js';
import { err, ok, type Result } from '../core/result.js';
import type { Booted } from './boot.js';
import { readSettings } from './settings-view.js';

/** The commands a choice in the dialog runs, and nothing else — `/model` for a server of yours typed in its row (task row
 *  127), whose answer the row says. */
export const QUIET: ReadonlySet<string> = new Set(['/effort', '/review', '/github', '/tests', '/suggest', '/theme', '/marks', '/own-calls', '/settings', '/browser', '/learn', '/eye', '/model', '/codex-login', '/update']);
/** A rule the rules tab sets back to Briefy's default, by its id: forgotten by the one curator, with no line in the chat. */
const FORGET = /^\/forget\s+(\S+)$/u;

/** **The rules the dialog keeps** (task row 97; the owner, 2026-10-08: "when i click on \"this project\" it takes me in
 *  chat"): a preference, a worker count, a spend ceiling — each the line you could have typed, kept by the one curator
 *  as a typed one is, with no turn. Source `settings`: it holds everywhere unless its own words name a place. */
export const dialogRule = (line: string): boolean => {
  const said = memoryLine(line.trim());
  return preferenceOf(said) !== null || limitOfRule(said) !== null || liftOf(said)?.kind === 'spend';
};

type Answering = (params: unknown) => Promise<Result<unknown, string>>;

export const settingsHandlers = (b: Pick<Booted, 'folder' | 'repo' | 'store' | 'tasks' | 'front' | 'curator'>): readonly (readonly [string, Answering])[] => [
  ...commandOptionHandlers(b),
  ...commandPreviewHandlers(b),
  // Briefy's own ChatGPT plan (task row 106): its account, kept, signed out — the tokens stay in the daemon.
  ...chatgptHandlers(b.store),
  ['settings.get', async () => ok(await readSettings({ cwd: b.folder, repo: b.repo, store: b.store, tasks: b.tasks, fleet: b.front.settings.fleet }))],
  [
    'settings.set',
    (params) => {
      const p = settingsSetParams.safeParse(params);
      if (!p.success) return Promise.resolve(err('settings.set needs {line}'));
      const forgot = memoryIdOf(FORGET.exec(p.data.line.trim())?.[1] ?? '');
      if (forgot !== null) return Promise.resolve(b.curator.forget(forgot, { quiet: true }));
      if (dialogRule(p.data.line)) {
        const kept = proposeLine(b.curator, { text: p.data.line, source: 'settings' });
        return Promise.resolve(kept.ok ? ok(kept.value.ack) : err(kept.error));
      }
      const [name = ''] = p.data.line.trim().split(/\s+/u);
      return QUIET.has(name) ? b.front.settings.line(p.data.line) : Promise.resolve(err(`${name} is not a choice the settings dialog makes — type it in the composer`));
    },
  ],
];
