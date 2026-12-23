import { describe, expect, it } from 'vitest';
import { MENU_COMMANDS } from '../core/commands.js';
import { applyMention, mentionAt, slashItems } from './menu.js';

describe('slash menu and mentions', () => {
  // The registry's listed names plus the client's own five. Counted off the registry as well as written out, so
  // the day one is added or cut both say so — `/browser` joined on 2026-09-18 (T3), `/eye` on 2026-09-19 (T6),
  // `/login` on 2026-09-21 (T43), `/linear` and `/slack` on 2026-09-27 (plan step 2c), `/audit` on 2026-09-27 (plan step 3),
  // `/turns`, `/undo` and `/again` on 2026-09-27 (rooms task row 6), `/failures` on 2026-10-01 (task row 32),
  // `/import` on 2026-10-03 (task row 52), the client's own `/tour` the same day (task row 54), `/rename` on 2026-10-06
  // (task row 66), `/key` on 2026-10-09 (task row 109), `/into` on 2026-10-10 (task row 123), `/first` on 2026-10-17 (S58),
  // `/ledger` on 2026-10-18 (Part D of the owner's 2026-10-17 goal).
  const LISTED = MENU_COMMANDS.length + 5;
  it('lists every command on a bare slash, filters by prefix, forgives one typo, and opens guided commands and keeps arguments for expert shortcuts', () => {
    expect(slashItems('/')).toHaveLength(LISTED);
    expect(slashItems("/")).toHaveLength(58);
    expect(slashItems('/dr').map((i) => i.label)).toEqual(['/drop', '/drive']);
    expect(slashItems('/merg').map((i) => i.label)).toEqual(['/merge']);
    expect(slashItems('/mrege').map((i) => i.label)).toEqual(['/merge']);
    expect(slashItems('/merge')[0]?.insert).toBe('/merge');
    expect(slashItems('/merge')[0]?.hint).toBe('<id>');
    expect(slashItems('/init')[0]?.insert).toBe('/init');
    expect(slashItems('/init 3')).toEqual([]);
    expect(slashItems('hello')).toEqual([]);
  });

  // The five typed-only names are off the list and still reachable by typing one in full — that is what "typed,
  // off the menu" means, and a name the menu cannot complete at all is a name nobody finds (pass 4 §1).
  it('lists none of the five typed-only names, and still completes each in full', () => {
    const listed = new Set(slashItems('/').map((i) => i.label));
    for (const name of ['/use', '/role', '/pin', '/theme', '/relay', '/decisions', '/export']) {
      expect(listed.has(name), name).toBe(false);
      expect(slashItems(name).map((i) => i.label), name).toEqual([name]);
    }
  });

  // Cut, not hidden: the menu offers nothing for a name that is gone, and the one row it shows says so rather
  // than closing. Where it went is the *answer's* business (`noSuchCommand`), not the menu's.
  it('offers nothing for a command that was cut', () => {
    for (const name of ['/board', '/hunks', '/grants', '/cost']) {
      const [first, ...rest] = slashItems(name);
      expect(first, name).toMatchObject({ label: `no command matches ${name}`, insert: name });
      expect(rest.map((i) => i.label), name).not.toContain(name);
    }
  });
  // The developer drive, 2026-12-10: `/cli` found `/clear` alone. The commands whose help says the word follow the
  // near misses; where no name is near, they follow the row that sends what you typed, so ⏎ never runs one of them.
  it('finds commands by what their help says, after the names', () => {
    expect(slashItems('/cli').map((i) => i.label)).toEqual(expect.arrayContaining(['/clear', '/drive', '/agents']));
    expect(slashItems('/cli')[0]?.label).toBe('/clear');
    const [typed, ...said] = slashItems('/cost');
    expect(typed).toMatchObject({ label: 'no command matches /cost', insert: '/cost', help: '↓ the commands below say it in their help' });
    expect(said.map((i) => i.label)).toContain('/status');
  });
  it('narrows as you type and never closes: a draft that matches nothing still says so (§A3)', () => {
    // Every further character filters the list; none of them may make the dialog disappear (§6).
    for (const draft of ['/', '/s', '/st', '/sta', '/stat', '/statu', '/status']) expect(slashItems(draft).length).toBeGreaterThan(0);
    // A space after the slash narrows nothing, so it is still the whole menu.
    expect(slashItems('/ ')).toHaveLength(MENU_COMMANDS.length + 5);
    // Two letters no command begins with: one row, and it is not runnable as a command name.
    const none = slashItems('/zq');
    expect(none).toHaveLength(1);
    expect(none[0]?.label).toContain('no command matches');
    expect(none[0]?.insert).toBe('/zq');
  });
  it('finds the @ token under the cursor, offers files, and completes it', () => {
    const text = 'explain @src/in please';
    const m = mentionAt(text, 'explain @src/in'.length);
    expect(m).toEqual({ start: 8, query: 'src/in' });
    expect(applyMention(text, 8, 'explain @src/in'.length, 'src/index.ts')).toEqual({ text: 'explain @src/index.ts  please', cursor: 22 });
    expect(mentionAt('tell @5 to stop', 7)).toBeNull();
  });
  it('keeps saying what a command still needs once its name is typed', () => {
    const [waiting] = slashItems('/tell ');
    expect(waiting).toMatchObject({ label: '/tell', hint: '<task> <words>', insert: '/tell ' });
    const [filled] = slashItems('/tell 2 do it again');
    expect(filled?.insert).toBe('/tell 2 do it again');
  });
});

describe('aliases', () => {
  it('leaves a command open only when it needs an argument, so an optional one still runs', () => {
    // `/budget [usd]` runs on Enter; `/tell <task> <words>` waits for what it cannot do without.
    expect(slashItems('/budget').map((i) => i.insert)).toEqual(['/budget']);
    expect(slashItems('/review').map((i) => i.insert)).toEqual(['/review']);
    expect(slashItems('/tell').map((i) => i.insert)).toEqual(['/tell']);
  });

  it('never shadows a real command with an older nickname for another one', () => {
    // `/status` was an alias for `/board` before it was a command; the alias offered the wrong one (R27 session).
    expect(slashItems('/status').map((i) => i.label)).toEqual(['/status']);
    // `/quit` is gone as a command (pass 4 §1) and stays an alias: a name the menu completes to `/exit` is a
    // softer landing than a refusal, and taking the row runs `/exit` rather than the name that was typed.
    expect(slashItems('/q').map((i) => i.label)).toEqual(['/exit']);
    expect(slashItems('/quit').map((i) => i.insert)).toEqual(['/exit']);
  });

  it('offers the next legal token after the name, and only the literal ones (P3)', () => {
    const modes = slashItems('/mode ');
    expect(modes.map((i) => i.label)).toEqual(['manual', 'auto-edits', 'full-auto', 'plan', '/mode']);
    expect(modes[0]).toMatchObject({ insert: '/mode manual' });
    // `task` in [task|on|off] is an id the daemon owns, not a word to offer cold.
    expect(slashItems('/review ').map((i) => i.label)).toEqual(['on', 'off', '/review']);
    expect(slashItems('/review o').map((i) => i.label)).toEqual(['on', 'off', '/review']);
    // A grammar with no literals keeps the usage line and nothing else.
    expect(slashItems('/tell ').map((i) => i.label)).toEqual(['/tell']);
    for (const name of ['/diff', '/merge', '/pr', '/report', '/drop', '/resume', '/pause', '/recheck']) {
      expect(slashItems(`${name} `).map((i) => i.label), name).toEqual([name]);
      expect(slashItems(`${name} g3`)[0], name).toMatchObject({ hint: name === '/resume' ? '<id> [what holds]' : '<id>', insert: `${name} g3` });
    }
    // A word fully typed is no longer an offer.
    expect(slashItems('/mode plan').map((i) => i.label)).toEqual(['/mode']);
  });
});

describe('the commands of the chat’s own CLI', () => {
  const OWN = [
    { value: '/hello', label: '/hello <name>', description: '(Your CLI) say hello' }, { value: '/compact', label: '/compact [what to keep]', description: '(Your CLI) make it shorter' },
    { value: '/fix-issue', label: '/fix-issue issue number' }, { value: '/recap', label: '/recap' },
  ];
  const picks = (draft: string): readonly string[] => slashItems(draft, OWN).map((i) => i.insert);

  it('stand after Briefy’s, whole and as they are typed', () => {
    expect(slashItems('/', OWN).slice(slashItems('/').length).map((i) => i.label)).toEqual(OWN.map((c) => c.value));
    expect(picks('/mer')).toEqual(['/merge']);
    expect(slashItems('/hel', OWN).map((i) => i.label)).toEqual(['/help', '/hello']);
  });

  it('wait on the line for what they take, run where they take nothing or it may be left out, and are sent once typed in full', () => {
    expect([picks('/hell'), picks('/fix-'), picks('/compa'), picks('/reca')]).toEqual([['/hello '], ['/fix-issue '], ['/compact'], ['/recap']]);
    expect(picks('/hello')).toEqual(['/hello']);
    expect(slashItems('/hello ', OWN)).toEqual([{ label: '/hello', hint: '<name>', help: '(Your CLI) say hello', insert: '/hello' }]);
    expect(picks('/hello sam')).toEqual(['/hello sam']);
    expect(picks('/recap now')).toEqual([]);
  });

  it('stand second, after /cli, where Briefy has the name', () => {
    const both = [{ value: '/cli init', label: '/cli init', description: '(Your CLI) write the notes' }, { value: '/cli rename', label: '/cli rename [name]' }];
    const said = (draft: string): readonly string[] => slashItems(draft, both).map((i) => i.insert);
    expect([said('/ini'), said('/init')]).toEqual([['/init', '/cli init'], ['/init', '/cli init']]);
    expect([said('/cli'), said('/cli re'), said('/cli rename'), said('/cli rename shop')]).toEqual([['/cli init', '/cli rename'], ['/cli rename'], ['/cli rename'], ['/cli rename shop']]);
    expect(said('/')).toHaveLength(slashItems('/').length + both.length);
  });
});
