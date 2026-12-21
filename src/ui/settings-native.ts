// Native login preferences within the existing Settings skeleton; signing in is always the user's own command.
import { kOf } from './paint/units.js';
import { kept, WAITING, type ChoiceRow, type FactRow, type GoRow, type SettingsInput, type TypedRow } from './settings-model.js';

const MAX_PERCENT = 100;
/** The card's answer in words: `keep-going` was shown as it is kept. */
const NOTICE_SAID: Readonly<Record<string, string>> = { pending: 'asked, not answered yet', 'keep-going': 'keep going', stop: 'stopped here' };
/** The weekly rows act only on Briefy's own sign-in (2026-12-12): on the shared one, the default, they are not shown. */
const own = (s: SettingsInput): boolean => s.view?.nativeCodex?.enabled === true;
export const nativeLogin: ChoiceRow = {
  kind: 'choice', id: 'native-codex', name: 'Codex sign-in',
  standard: 'sharing',
  help: 'The sign-in Codex workers and chat use. Your own Codex is untouched.',
  applies: 'applies after briefy stop, then briefy',
  details: 'Switching back to shared keeps Briefy’s own sign-in saved. /codex-login shows the sign-in command.',
  choices: [{ word: 'sharing', label: 'shared' }, { word: 'native', label: 'Briefy’s own' }],
  current: (s) => own(s) ? 'native' : 'sharing',
  choose: (word) => kept(`/codex-login ${word}`),
  means: (word) => word === 'native' ? 'Briefy’s own: a separate sign-in · adds a weekly stop and usage rows' : 'shared: uses your ChatGPT sign-in, the one your Codex CLI uses',
};
export const nativeStop: TypedRow = {
  kind: 'typed', id: 'native-codex-stop', name: 'Weekly stop', shows: own,
  help: 'Stops Codex work at this share of your weekly limit.', applies: 'Default: off · running turns finish',
  shown: (s) => { if (s.view === null) return WAITING; const stop = s.view.nativeCodex?.stopAt ?? null; return { text: stop === null ? 'off' : `${String(stop)}%`, tone: 'plain' }; },
  unit: '', fits: (text) => text.length <= 'off'.length && /^(?:o(?:ff?)?|\d*)$/u.test(text),
  rule: (text) => text === 'off' || (/^\d+$/u.test(text) && Number(text) >= 1 && Number(text) <= MAX_PERCENT) ? { line: `/codex-login stop ${text}` } : null,
  wants: () => 'Type off, or a whole percentage from 1 to 100.', more: () => 'off, or a whole percentage from 1 to 100 · ↵ types it',
};
export const nativeWeek: FactRow = {
  kind: 'fact', id: 'native-codex-week', name: 'Codex use this week', shows: own, help: 'Codex tokens Briefy recorded this week, and your account’s share.',
  shown: (s) => { const use = s.view?.nativeCodex?.usage ?? null; return use === null ? { text: 'not active', tone: 'quiet' } : { text: `${kOf(use.input + use.output)} recorded tokens · account ${use.accountUsed === null ? 'unknown' : `${String(use.accountUsed)}%`}`, tone: 'plain' }; },
  more: () => 'The account share shows when Codex reports it',
};
export const nativeContinue: GoRow = {
  kind: 'go', id: 'native-codex-continue', name: 'At 85% of the week', shows: own,
  help: 'At 85% of your weekly limit, a card asks whether to keep going or stop.',
  shown: (s) => ({ text: NOTICE_SAID[s.view?.nativeCodex?.noticeChoice ?? ''] ?? 'not asked yet', tone: 'plain' }),
  verb: () => 'keep going', go: () => kept('/codex-login keep-going'),
  more: () => 'After “Stop here”, ↵ resumes · the weekly stop stays as it is',
};
