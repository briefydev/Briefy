// The dialog's own rule rows move once to their settings: only a row the dialog kept, word for word as it wrote it.
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { readConfig } from '../core/config.js';
import { holdSettings, settingIn } from '../core/setting.js';
import { bootHarness } from '../harness/fixture.js';
import { dialogSettings, moveDialogRules } from './dialog-rules.js';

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

describe('the dialog’s rule rows, moved to settings', () => {
  it('reads each line the dialog wrote as its setting, where the row held it, the newest of each kind last', () => {
    const h = kept([
      ['never add co-author lines', null], ['always squash merges', null], ['always rebase merges in this project', API], ['always merge into dev in this project', API],
      ['new rules apply to every project', null], ['run at most 3 workers in this project', API], ['run at most 4 workers globally', null],
      ['spend up to $12.5 per planned work', null], ['spend up to $40 a day', null], ['allow co-author lines', null],
    ]);
    expect(dialogSettings(h.store)).toMatchObject({
      settings: {
        '': { coauthor: 'on', way: 'squash', fresh: 'everywhere', workers: 4, goalUsd: 12.5, dayUsd: 40 },
        [API]: { way: 'rebase', into: 'dev', here: 3 },
      },
    });
    expect(dialogSettings(h.store).ids).toHaveLength(10);
  });

  it('leaves the same words said in the chat, and any other wording, as rules', () => {
    const chat = kept([['never add co-author lines', null], ['spend up to $40 a day', null]], 'turn:t1');
    expect(dialogSettings(chat.store)).toEqual({ settings: {}, ids: [] });
    const other = bootHarness();
    for (const text of ['never add co-author lines please', 'spend up to $40 per day', 'run at most 0 workers globally', 'always merge into dev']) other.store.insertMemory({ text, kind: 'rule', source: 'settings' });
    expect(dialogSettings(other.store)).toEqual({ settings: {}, ids: [] });
  });

  it('keeps the settings in the file, holds them, and forgets the rows they came from', async () => {
    const h = kept([['always squash merges', null], ['spend up to $30 a day', null], ['always merge into dev in this project', API]]);
    const path = join(await tempDir(), 'config.json');
    // Moved once: the second start finds no row, and the file says the same.
    for (const start of [1, 2]) {
      await moveDialogRules(h.store, path);
      expect([start, (await readConfig(path)).prefer]).toEqual([start, { '': { way: 'squash', dayUsd: 30 }, [API]: { into: 'dev' } }]);
    }
    expect([settingIn('way', API)?.value, settingIn('into', API), settingIn('dayUsd', '/r/site')]).toEqual(['squash', { value: 'dev', here: true }, { value: 30, here: false }]);
    expect(h.store.byKind('rule')).toEqual({ ok: true, value: [] });
  });
});
