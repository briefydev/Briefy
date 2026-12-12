// **A rule, said before you send it** (task row 93): the bar says a line will be kept as a rule and where it will hold, ⇥
// moves where by writing the words, a correction said twice earns a one-key chip, and the settings dialog's rules tab
// runs the lines you could have typed.
import { describe, expect, it } from 'vitest';
import { keyContext, NO_KEYS } from '../evals/kit.js';
import { emptyEditor } from './editor.js';
import { routeKey } from './keymap.js';
import { offersOf } from './offer.js';
import { nextPlace, ruleHint, typingRule } from './rule-draft.js';
import { SETTINGS_DEMO } from './screens/settings-dialog.js';
import { rowsOf, type ChoiceRow, type SettingsInput } from './settings-model.js';
import { TABS, tabNamed } from './settings-rows.js';

describe('a line that will be kept as a rule (row 93)', () => {
  it('is read as the daemon reads it — the router, then the kind it is kept as', () => {
    for (const line of ['# never merge into master', 'rule: in this project, never merge into master', 'no co-author lines', 'always squash merges']) {
      expect(typingRule(line), line).toBe(true);
    }
    // The chat's model keeps these or not (developer drive, 2026-12-10): no bar says "rule" before it has read them.
    for (const line of ['never merge into master', "don't merge to master", 'remember the api lives in src/api', 'what are my rules?', '!ls', '', `never ${'x'.repeat(600)}`]) {
      expect(typingRule(line), line).toBe(false);
    }
  });

  // S19: the bar said `# rule` over "#188 is done…", because the router kept it; a task's number is no sigil here either.
  it.each([
    ['#188 is done. Once its review is clean, merge it', false],
    ['#12', false],
    ['# never push to main', true],
    ['#never push', true],
    ['# 188 is the task to watch', true],
  ])('marks %j as a rule only where the router keeps it', (line, rule) => {
    expect(typingRule(line)).toBe(rule);
  });

  it('walks where it holds with ⇥ — your other place, then the team, then back — writing the words at its end', () => {
    const walk = (fresh: 'here' | 'everywhere'): readonly string[] => {
      const seen = ['never push to main'];
      for (let i = 0; i < 3; i += 1) seen.push(nextPlace(seen.at(-1) ?? '', fresh));
      return seen;
    };
    expect(walk('everywhere')).toEqual(['never push to main', 'never push to main in this project', 'never push to main for the team', 'never push to main']);
    expect(walk('here')).toEqual(['never push to main', 'never push to main in every project', 'never push to main for the team', 'never push to main']);
  });

  it('says where it will hold on the bar, and where ⇥ moves it', () => {
    expect(ruleHint('never push to main', 'everywhere')).toEqual({ text: '# rule · every project · ⇥ this project', short: '# rule · every project' });
    expect(ruleHint('never push to main', 'here')).toEqual({ text: '# rule · this project · ⇥ every project', short: '# rule · this project' });
    expect(ruleHint('for the team: never push to main', 'everywhere').text).toBe('# rule · the team · .briefy.json · ⇥ every project');
  });

  it('takes ⇥ for its place on a rule line, and leaves ⇥ its own job on any other', () => {
    const tab = (text: string): ReturnType<typeof routeKey> => routeKey(keyContext({ key: { ...NO_KEYS, tab: true }, editor: { ...emptyEditor(), text, cursor: text.length } }));
    // With no rule on it, a rule stays in its project (task row 97): ⇥ offers the other place first.
    expect(tab('# never push to main')).toEqual([{ type: 'edit', action: { type: 'set', text: '# never push to main in every project' } }]);
    expect(tab('what changed today').some((c) => c.type === 'edit')).toBe(false);
  });
});

describe('a correction said twice (row 93)', () => {
  const offer = (said: string, before: readonly string[]): readonly string[] => offersOf({ reply: 'Got it.', said, tasks: [], selected: null, before }).map((c) => `${c.key} ${c.line}`);
  it('earns one chip that keeps it as a rule — only said the same way before, only where it was not kept already', () => {
    expect(offer('stop adding so many comments', ['Stop adding so many comments!'])).toEqual(['k # stop adding so many comments']);
    expect(offer('stop adding so many comments', [])).toEqual([]);
    expect(offer('stop adding so many comments', ['stop running the whole suite'])).toEqual([]);
    // Kept the first time with `#`, so there is nothing to offer; said bare twice, it is the owner's to keep (2026-12-10).
    expect(offer("# don't merge to master", ["# don't merge to master"])).toEqual([]);
    expect(offer("don't merge to master", ["don't merge to master"])).toEqual(["k # don't merge to master"]);
    expect(offer('how is it going', ['how is it going'])).toEqual([]);
  });
});

describe('the rules tab (row 93)', () => {
  const rules = rowsOf(TABS[tabNamed('rules')]);
  const row = (id: string): ChoiceRow => {
    const found = rules.find((r) => r.id === id);
    if (found?.kind !== 'choice') throw new Error(`no choice ${id}`);
    return found;
  };
  const holding = (held: NonNullable<SettingsInput['view']>['rules']['held']): SettingsInput => ({ ...SETTINGS_DEMO, view: SETTINGS_DEMO.view === null ? null : { ...SETTINGS_DEMO.view, rules: { fresh: 'here', held, here: true } } });

  it('lists where new rules go, the co-author line, the branch work lands on, and how it lands', () => {
    expect(rules.map((r) => r.id)).toEqual(['rules-fresh', 'rules-coauthor', 'rules-way', 'rules-into']);
  });

  // The quiet door the other tabs use (task row 97: "when i click on \"this project\" it takes me in chat").
  const kept = (line: string): unknown => [{ type: 'call', method: 'settings.set', params: { line } }];
  it('keeps the line you could have typed in place — where the rule in force holds — never the team’s', () => {
    expect(row('rules-fresh').choose('everywhere', SETTINGS_DEMO)).toEqual(kept('# new rules apply to every project'));
    expect(row('rules-coauthor').current(SETTINGS_DEMO)).toBe('off');
    expect(row('rules-coauthor').choose('on', SETTINGS_DEMO)).toEqual(kept('# allow co-author lines'));
    expect(row('rules-coauthor').current(holding([{ kind: 'coauthor', value: 'on', id: 7, where: 'everywhere' }]))).toBe('on');
    expect(row('rules-coauthor').choose('off', holding([{ kind: 'coauthor', value: 'on', id: 7, where: 'here' }]))).toEqual(kept('# never add co-author lines in this project'));
    expect(row('rules-coauthor').choose('off', holding([{ kind: 'coauthor', value: 'on', id: 7, where: 'team' }]))).toEqual([{ type: 'say', text: 'the team’s .briefy.json holds this rule — change it there' }]);
    expect(row('rules-way').current(SETTINGS_DEMO)).toBe('default');
    expect(row('rules-way').choose('merge', SETTINGS_DEMO)).toEqual(kept('# always use merge commits'));
    expect(row('rules-way').choose('default', holding([{ kind: 'way', value: 'rebase', id: 9, where: 'everywhere' }]))).toEqual(kept('/forget m9'));
  });
});
