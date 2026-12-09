// Native login preferences within the existing Settings skeleton; signing in is always the user's own command.
import { kOf } from './paint/units.js';
import { kept, WAITING, type ChoiceRow, type FactRow, type GoRow, type TypedRow } from './settings-model.js';

const MAX_PERCENT = 100;
export const nativeLogin: ChoiceRow = {
  kind: 'choice', id: 'native-codex', name: 'Codex login',
  help: 'Codex workers and chat; rooms keep their current login.',
  choices: [{ word: 'sharing', label: 'ChatGPT sharing' }, { word: 'native', label: 'Briefy’s own login' }],
  current: (s) => s.view?.nativeCodex?.enabled === true ? 'native' : 'sharing',
  choose: (word) => kept(`/codex-login ${word}`),
  means: (word) => word === 'native' ? 'Sign in once for Briefy; your Codex stays separate. /codex-login shows your command; restart applies this choice.' : 'ChatGPT sharing after restart; the native profile stays intact.',
};
export const nativeStop: TypedRow = {
  kind: 'typed', id: 'native-codex-stop', name: 'Optional weekly stop',
  help: 'Optional account-week stop; off by default. Running turns finish.',
  shown: (s) => { if (s.view === null) return WAITING; const stop = s.view.nativeCodex?.stopAt ?? null; return { text: stop === null ? 'off' : `${String(stop)}%`, tone: 'plain' }; },
  unit: '', fits: (text) => text.length <= 'off'.length && /^(?:o(?:ff?)?|\d*)$/u.test(text),
  rule: (text) => text === 'off' || (/^\d+$/u.test(text) && Number(text) >= 1 && Number(text) <= MAX_PERCENT) ? `/codex-login stop ${text}` : null,
  wants: 'Type off, or a whole percentage from 1 to 100.', more: 'Type off or 1–100. This stop is separate from the 85% heads-up.',
};
export const nativeWeek: FactRow = {
  kind: 'fact', id: 'native-codex-week', name: 'Briefy this week', help: 'Briefy’s recorded Codex tokens; account allowance is separate.',
  shown: (s) => { const use = s.view?.nativeCodex?.usage ?? null; return use === null ? { text: 'not active', tone: 'quiet' } : { text: `${kOf(use.input + use.output)} recorded tokens · account ${use.accountUsed === null ? 'unknown' : `${String(use.accountUsed)}%`}`, tone: 'plain' }; },
  more: () => 'Recorded tokens are not subscription percent. Unknown account usage is shown as unknown.',
};
export const nativeContinue: GoRow = {
  kind: 'go', id: 'native-codex-continue', name: '85% choice',
  help: 'At 85%, one card asks whether to keep going or stop this week.',
  shown: (s) => ({ text: s.view?.nativeCodex?.noticeChoice === '' ? 'not asked yet' : s.view?.nativeCodex?.noticeChoice ?? 'not asked yet', tone: 'plain' }),
  verb: () => 'keep going', go: () => kept('/codex-login keep-going'),
  more: () => 'Resume after “Stop here”; the optional stop setting is unchanged.',
};
