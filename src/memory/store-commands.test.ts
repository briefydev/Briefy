// Scale step 6c (design §4.6): a command's id is remembered in the store for a day, across a restart — what it said, or
// that the daemon running it ended mid-run — and a store that never had the table opens all the same.
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshStore } from '../harness/fixture.js';
import { tempDir } from '../workers/fixture.js';
import { RELAY } from '../core/relay.js';
import { openDb } from './db.js';
import { openStore } from './store.js';

const T0 = 1_000_000;

describe('a command remembered by its id', () => {
  it('is new once, running while it runs, then ran with its answer — to this daemon and the next', () => {
    const s = freshStore();
    expect(s.commandBegin('c', 'A', T0)).toEqual({ ok: true, value: { state: 'new' } });
    expect(s.commandBegin('c', 'A', T0 + 1)).toEqual({ ok: true, value: { state: 'running' } });
    s.commandEnd('c', '{"merged":true}');
    expect(s.commandBegin('c', 'B', T0 + 2)).toEqual({ ok: true, value: { state: 'ran', answer: '{"merged":true}' } });
    s.close();
  });

  it('was cut where the daemon that began it ended before it did; is forgotten where refused; and lets go after a day', () => {
    const s = freshStore();
    s.commandBegin('cut', 'A', T0);
    expect(s.commandBegin('cut', 'B', T0 + 1)).toEqual({ ok: true, value: { state: 'cut' } });
    s.commandBegin('refused', 'A', T0);
    s.commandForget('refused');
    expect(s.commandBegin('refused', 'A', T0 + 1)).toEqual({ ok: true, value: { state: 'new' } });
    s.commandBegin('old', 'A', T0);
    s.commandEnd('old', 'x'.repeat(70_000));
    expect(s.commandBegin('old', 'A', T0 + 1)).toEqual({ ok: true, value: { state: 'ran', answer: null } });
    expect(s.commandBegin('old', 'A', T0 + RELAY.ranMs + 1)).toEqual({ ok: true, value: { state: 'new' } });
    s.close();
  });

  it('opens read-only on a store an older Briefy made, with no table: a command there answers an error, never throws', async () => {
    // An older Briefy's store: everything today's has, but this table.
    const older = join(await tempDir(), 'older.sqlite');
    const today = openStore(older);
    if (today.ok) today.value.close();
    const raw = openDb(older);
    raw.exec('DROP TABLE commands');
    raw.close();
    const read = openStore(older, () => undefined, { reading: true });
    if (!read.ok) throw read.error;
    expect(read.value.commandBegin('c', 'A', T0).ok).toBe(false);
    read.value.close();
  });
});
