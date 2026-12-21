// The dialog's own rule rows move once to their settings: only a row the dialog kept, word for word as it wrote it.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readConfig } from '../core/config.js';
import { holdSettings, settingIn } from '../core/setting.js';
import { bootHarness } from '../harness/fixture.js';
import { createCurator } from './curator.js';
import { proposeLine } from './keep.js';
import { dialogSettings, moveDialogRules } from './dialog-rules.js';

const API = '/r/api';

afterEach(() => {
  holdSettings({});
});

/** A store holding each line as the dialog kept it (source `settings`), through the curator of the `api` repo. */
const kept = (lines: readonly string[], source = 'settings'): ReturnType<typeof bootHarness> => {
  const h = bootHarness();
  const api = createCurator(h.store, h.bus, API);
  for (const text of lines) {
    const r = proposeLine(api, { text, source });
    if (!r.ok) throw new Error(r.error);
  }
  return h;
};

const texts = (h: ReturnType<typeof bootHarness>): readonly string[] => {
  const rows = h.store.byKind('rule');
  return rows.ok ? rows.value.map((m) => m.text) : [];
};

describe('the dialog’s rule rows, moved to settings', () => {
  it('reads each line the dialog wrote as its setting, where the row held it, the newest of each kind last', () => {
    const h = kept([
      '# never add co-author lines', '# always squash merges', '# always rebase merges in this project', 'always merge into dev in this project',
      '# new rules apply to every project', '# run at most 3 workers in this project', '# run at most 4 workers globally',
      'spend up to $12.5 per planned work', 'spend up to $40 a day', '# allow co-author lines',
    ]);
    expect(dialogSettings(h.store)).toMatchObject({
      settings: {
        '': { coauthor: 'on', way: 'squash', fresh: 'everywhere', workers: 4, goalUsd: 12.5, dayUsd: 40 },
        [API]: { way: 'rebase', into: 'dev', here: 3 },
      },
    });
    // The dialog's allow took its never's place when it was kept, so nine rows remain.
    expect(dialogSettings(h.store).ids).toHaveLength(9);
  });

  it('leaves the same words said in the chat, and any other wording, as rules', () => {
    const chat = kept(['never add co-author lines', 'spend up to $40 a day'], 'turn:t1');
    expect(dialogSettings(chat.store)).toEqual({ settings: {}, ids: [] });
    const other = bootHarness();
    for (const text of ['never add co-author lines please', 'spend up to $40 per day', 'run at most 0 workers globally', 'always merge into dev']) other.store.insertMemory({ text, kind: 'rule', source: 'settings' });
    expect(dialogSettings(other.store)).toEqual({ settings: {}, ids: [] });
  });

  it('keeps the settings in the file, holds them, and forgets the rows they came from', async () => {
    const h = kept(['# always squash merges', 'spend up to $30 a day', 'always merge into dev in this project']);
    const path = join(await mkdtemp(join(tmpdir(), 'briefy-moved-')), 'config.json');
    await moveDialogRules(h.store, path);
    expect((await readConfig(path)).prefer).toEqual({ '': { way: 'squash', dayUsd: 30 }, [API]: { into: 'dev' } });
    expect([settingIn('way', API)?.value, settingIn('into', API), settingIn('dayUsd', '/r/site')]).toEqual(['squash', { value: 'dev', here: true }, { value: 30, here: false }]);
    expect(texts(h)).toEqual([]);
    await moveDialogRules(h.store, path);
    expect((await readConfig(path)).prefer).toEqual({ '': { way: 'squash', dayUsd: 30 }, [API]: { into: 'dev' } });
  });
});
