// Native login preferences within the existing Settings skeleton; signing in is always the user's own command.
import { kOf } from './paint/units.js';
import { kept, WAITING, type ChoiceRow, type FactRow, type GoRow, type TypedRow } from './settings-model.js';

const MAX_PERCENT = 100;
export const nativeLogin: ChoiceRow = {
  kind: 'choice', id: 'native-codex', name: 'Codex login',
  standard: 'sharing',
  help: 'The login Codex workers and chat use. Your own sessions keep theirs.',
  choices: [{ word: 'sharing', label: 'ChatGPT sharing' }, { word: 'native', label: 'Briefy’s own login' }],
  current: (s) => s.view?.nativeCodex?.enabled === true ? 'native' : 'sharing',
  choose: (word) => kept(`/codex-login ${word}`),
  means: (word) => word === 'native' ? 'Briefy signs in once with its own login, and your Codex stays separate. `/codex-login` shows the command. Applies after a restart.' : 'Briefy shares your ChatGPT sign-in after a restart. Briefy’s own login stays saved.',
};
export const nativeStop: TypedRow = {
  kind: 'typed', id: 'native-codex-stop', name: 'Weekly stop',
  help: 'Stops Codex work at this share of your weekly limit.',
  shown: (s) => { if (s.view === null) return WAITING; const stop = s.view.nativeCodex?.stopAt ?? null; return { text: stop === null ? 'off' : `${String(stop)}%`, tone: 'plain' }; },
  unit: '', fits: (text) => text.length <= 'off'.length && /^(?:o(?:ff?)?|\d*)$/u.test(text),
  rule: (text) => text === 'off' || (/^\d+$/u.test(text) && Number(text) >= 1 && Number(text) <= MAX_PERCENT) ? `/codex-login stop ${text}` : null,
  wants: 'Type off, or a whole percentage from 1 to 100.', more: 'Off by default. Type off or 1–100. Running turns finish.',
};
export const nativeWeek: FactRow = {
  kind: 'fact', id: 'native-codex-week', name: 'Briefy use this week', help: 'Codex tokens Briefy recorded this week, not your account’s allowance.',
  shown: (s) => { const use = s.view?.nativeCodex?.usage ?? null; return use === null ? { text: 'not active', tone: 'quiet' } : { text: `${kOf(use.input + use.output)} recorded tokens · account ${use.accountUsed === null ? 'unknown' : `${String(use.accountUsed)}%`}`, tone: 'plain' }; },
  more: () => 'Account use Briefy cannot read shows as unknown.',
};
export const nativeContinue: GoRow = {
  kind: 'go', id: 'native-codex-continue', name: 'At 85% of the week',
  help: 'At 85% of your weekly limit, a card asks whether to keep going or stop.',
  shown: (s) => ({ text: s.view?.nativeCodex?.noticeChoice === '' ? 'not asked yet' : s.view?.nativeCodex?.noticeChoice ?? 'not asked yet', tone: 'plain' }),
  verb: () => 'keep going', go: () => kept('/codex-login keep-going'),
  more: () => 'After “Stop here”, ↵ resumes. The weekly stop setting stays as it is.',
};
