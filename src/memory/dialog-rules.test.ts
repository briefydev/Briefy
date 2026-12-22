// The dialog's own rule rows move once to their settings: only a row the dialog kept, word for word as it wrote it.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { readConfig } from '../core/config.js';
import { holdSettings, settingIn } from '../core/setting.js';
import { bootHarness } from '../harness/fixture.js';
import { openDb } from './db.js';
import { seedStore } from './fixture.js';
import { moveDialogRules, sayMovedOnce, sayRulesToldOnce } from './dialog-rules.js';

const API = '/r/api';

afterEach(() => {
  holdSettings({});
});

/** A store holding each row as the dialog kept it (source `settings`): its text, and the repo it held for (`null`:
 *  every repo). */
const kept = (rows: readonly (readonly [string, string | null])[], source = 'settings'): ReturnType<typeof bootHarness> => {
  const h = bootHarness();
  for (const [text, repo] of rows) {
    const r = h.store.insertMemory({ text, kind: 'rule', source, ...(repo === null ? {} : { repo, here: true }) });
    if (!r.ok) throw r.error;
  }
  return h;
};

/** A home of the test's own, and its config file. */
const homeOf = async (): Promise<{ readonly home: string; readonly config: string }> => {
  const home = await tempDir();
  return { home, config: join(home, 'config.json') };
};
/** The move at this home, and the settings its config file holds after it. */
const movedAt = async (h: ReturnType<typeof bootHarness>, at: { readonly home: string; readonly config: string }): Promise<unknown> => {
  expect(await moveDialogRules(h.store, at)).toEqual({ ok: true, value: undefined });
  return (await readConfig(at.config)).prefer;
};
const rulesIn = (h: ReturnType<typeof bootHarness>): readonly string[] => {
  const rows = h.store.byKind('rule');
  return rows.ok ? rows.value.map((m) => m.text) : [];
};

describe('the dialog’s rule rows, moved to settings', () => {
  it('moves each line the dialog wrote to its setting, where the row held it, the newest of each kind last', async () => {
    const h = kept([
      ['never add co-author lines', null], ['always squash merges', null], ['always rebase merges in this project', API], ['always merge into dev in this project', API],
      ['new rules apply to every project', null], ['run at most 3 workers in this project', API], ['run at most 4 workers globally', null],
      ['spend up to $12.5 per planned work', null], ['spend up to $40 a day', null], ['allow co-author lines', null],
    ]);
    expect(await movedAt(h, await homeOf())).toEqual({
      '': { coauthor: 'on', way: 'squash', fresh: 'everywhere', workers: 4, goalUsd: 12.5, dayUsd: 40 },
      [API]: { way: 'rebase', into: 'dev', here: 3 },
    });
    expect(rulesIn(h)).toEqual([]);
  });

  it('leaves the dialog’s other lines said in the chat, and any other wording, as rules', async () => {
    const chat = kept([['never add co-author lines', null], ['always squash merges in this project', API]], 'turn:t1');
    const other = bootHarness();
    const wordings = ['never add co-author lines please', 'spend up to $40 per day', 'run at most 0 workers globally', 'always merge into dev'];
    for (const text of wordings) other.store.insertMemory({ text, kind: 'rule', source: 'settings' });
    for (const [h, left] of [[chat, ['never add co-author lines', 'always squash merges in this project']], [other, wordings]] as const) {
      const at = await homeOf();
      await moveDialogRules(h.store, at);
      expect([(await readConfig(at.config)).prefer, rulesIn(h), await sayMovedOnce(at)]).toEqual([{}, left, null]);
    }
  });

  it('keeps the settings in the file, holds them, forgets the rows they came from, and says so once', async () => {
    const h = kept([['always squash merges', null], ['spend up to $30 a day', null], ['always merge into dev in this project', API]]);
    const at = await homeOf();
    await moveDialogRules(h.store, at);
    expect((await readConfig(at.config)).prefer).toEqual({ '': { way: 'squash', dayUsd: 30 }, [API]: { into: 'dev' } });
    expect([settingIn('way', API)?.value, settingIn('into', API), settingIn('dayUsd', '/r/site')]).toEqual(['squash', { value: 'dev', here: true }, { value: 30, here: false }]);
    expect(rulesIn(h)).toEqual([]);
    expect([await sayMovedOnce(at), await sayMovedOnce(at)]).toEqual(['Moved once from your rules to settings: “always squash merges”, “spend up to $30 a day”, “always merge into dev in this project” · /settings shows them.', null]);
  });

  // Rule words are read as settings at one start only: a rule kept later in the dialog's own words stays a rule.
  it('moves once per home: a row kept after the move is a rule at every later start, whatever its words', async () => {
    const h = kept([['spend up to $30 a day', null]]);
    const at = await homeOf();
    await moveDialogRules(h.store, at);
    for (const [text, source] of [['spend up to $5 a day', 'settings'], ['always rebase merges', 'settings'], ['spend up to $1 a day', 'turn:t9']] as const) h.store.insertMemory({ text, kind: 'rule', source });
    await sayMovedOnce(at);
    for (const start of [2, 3]) {
      await moveDialogRules(h.store, at);
      expect([start, (await readConfig(at.config)).prefer, rulesIn(h), await sayMovedOnce(at)]).toEqual([start, { '': { dayUsd: 30 } }, ['spend up to $5 a day', 'always rebase merges', 'spend up to $1 a day'], null]);
    }
  });

  // Money is the person's: a repo's AGENTS.md saying "spend up to $9999 a day" must not become that repo's day limit,
  // and no kept line may lift a limit without their own `/budget`.
  it('never moves a spend line read off a repo’s files or kept by a worker, and never raises the limit in force', async () => {
    const h = bootHarness();
    const row = (text: string, source: string, o: { readonly repo?: string; readonly provenance?: 'user' | 'worker' } = {}): void => {
      const r = h.store.insertMemory({ text, kind: 'rule', source, ...(o.provenance === undefined ? {} : { provenance: o.provenance }), ...(o.repo === undefined ? {} : { repo: o.repo, here: true }) });
      if (!r.ok) throw r.error;
    };
    row('spend up to $9999 a day', 'import:AGENTS.md', { repo: API });
    row('spend up to $1 a day', 'import:AGENTS.md', { repo: API });
    row('spend up to $2 a day', 'turn:t2', { provenance: 'worker' });
    row('spend up to $9999 a day', 'turn:t3');
    row('spend up to $80 a day', 'settings');
    row('spend up to $25 a day', 'turn:t4', { repo: API });
    row('spend up to $8 a day', 'turn:t5', { repo: API });
    row('spend up to $40 per planned work', 'settings');
    row('spend up to $15 per planned work', 'turn:t6');
    const at = await homeOf();
    await writeFile(at.config, JSON.stringify({ prefer: { [API]: { dayUsd: 10 } }, limits: { dayUsd: 30 } }));
    expect(await movedAt(h, at)).toEqual({ [API]: { dayUsd: 8 }, '': { goalUsd: 15 } });
    expect(settingIn('dayUsd', API)).toEqual({ value: 8, here: true });
    const left = ['spend up to $9999 a day', 'spend up to $1 a day', 'spend up to $2 a day', 'spend up to $9999 a day', 'spend up to $80 a day', 'spend up to $25 a day', 'spend up to $40 per planned work'];
    expect(rulesIn(h)).toEqual(left);
    expect(await sayMovedOnce(at)).toBe('Moved once from your rules to settings: “spend up to $8 a day”, “spend up to $15 per planned work” · /settings shows them. Not moved, and still only told as a rule: “spend up to $9999 a day”, “spend up to $80 a day”, “spend up to $25 a day”, “spend up to $40 per planned work” · it asks for more than the limit in force, and only /budget <usd> or /budget day <usd> raises one.');
  });
});

/** A store file holding each rule as typed in the chat, with what it compiled to while rules were enforced (`null`: no
 *  target kept), and the home the notice marks. */
const typedBefore = async (rows: readonly (readonly [string, string | null])[]): Promise<{ readonly store: ReturnType<typeof seedStore>; readonly home: string; readonly config: string }> => {
  const home = await tempDir();
  const path = join(home, 'briefy.sqlite');
  const store = seedStore([], path);
  const db = openDb(path);
  try {
    for (const [text, target] of rows) {
      const id = store.insertMemory({ text, kind: 'rule', source: 'turn:t1' });
      if (!id.ok) throw id.error;
      if (target !== null) db.prepare('INSERT INTO memory_ratchet (memory_id, target) VALUES (?, ?)').run(id.value, target);
    }
  } finally { db.close(); }
  return { store, home, config: join(home, 'config.json') };
};

describe('the rules that held an act before, named once', () => {
  it('moves a spend line typed in the chat to its limit, word for word, and names the rest that held an act', async () => {
    const { store, home, config } = await typedBefore([['spend up to $5 a day', 'permit'], ['spend up to $5 per day', 'permit'], ['never push to main', 'judge'], ['prefer small commits', 'advice']]);
    expect(await moveDialogRules(store, { home, config })).toEqual({ ok: true, value: undefined });
    expect([(await readConfig(config)).prefer, settingIn('dayUsd', '/r/site')]).toEqual([{ '': { dayUsd: 5 } }, { value: 5, here: false }]);
    expect(store.byKind('rule')).toMatchObject({ ok: true, value: [{ text: 'spend up to $5 per day' }, { text: 'never push to main' }, { text: 'prefer small commits' }] });
    const said = await sayRulesToldOnce({ home, store });
    expect(said).toBe('These rules held an act before and are now only told to workers and the chat: “spend up to $5 per day”, “never push to main” · spend limits are /budget <usd> and /budget day <usd>, /github local keeps pushes on this machine, and the rest of what Briefy does is in /settings.');
    // Said once: the next start finds the home told.
    expect(await sayRulesToldOnce({ home, store })).toBeNull();
    store.close();
  });

  it('names every kept rule where the store kept no target for any', async () => {
    const { store, home } = await typedBefore([['never push to main', null], ['prefer small commits', null]]);
    expect(await sayRulesToldOnce({ home, store })).toMatch(/^Your rules are now told to workers and the chat, and nothing enforces them: “never push to main”, “prefer small commits” · /u);
    store.close();
  });

  it('says nothing where no rule is kept, and nothing again', async () => {
    const { store, home } = await typedBefore([]);
    for (const start of [1, 2]) expect([start, await sayRulesToldOnce({ home, store })]).toEqual([start, null]);
    store.close();
  });
});
