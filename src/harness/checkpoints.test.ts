// The WAL's checkpoints on a thread (`checkpoints.ts`, scale step 1): the thread copies the WAL back into the file from
// a connection of its own, and the daemon's connection stops checkpointing only once that connection is open; a thread
// that cannot open the store, or is stopped, hands checkpoints back.
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from '../memory/db.js';
import { tempDir, until } from '../workers/fixture.js';
import { checkpointsOff } from './checkpoints.js';

const WAIT_MS = 10_000;
const ROWS = 200;
const ROW_CHARS = 1000;

describe('checkpoints on a thread', () => {
  it('copies the WAL into the file from its own connection, and hands checkpoints back on stop', async () => {
    const path = join(await tempDir(), 'b.sqlite');
    const writer = openDb(path);
    writer.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE t (x TEXT)');
    const add = writer.prepare('INSERT INTO t (x) VALUES (?)');
    for (let i = 0; i < ROWS; i += 1) add.run('x'.repeat(ROW_CHARS));
    // Every page is still in the WAL: the file holds its header page alone.
    const before = statSync(path).size;
    const said: boolean[] = [];
    const off = checkpointsOff({ checkpointHere: (yes) => said.push(yes) }, path);
    expect(await until(() => statSync(path).size > before && said.length > 0, WAIT_MS)).toBe(true);
    expect(said).toEqual([false]);
    await off.stop();
    expect(said).toEqual([false, true]);
    writer.close();
  });

  it('leaves checkpoints with the daemon when the thread cannot open the store', async () => {
    const said: boolean[] = [];
    const off = checkpointsOff({ checkpointHere: (yes) => said.push(yes) }, join(await tempDir(), 'none', 'b.sqlite'));
    expect(await until(() => said.length > 0, WAIT_MS)).toBe(true);
    expect(said).toEqual([true]);
    await off.stop();
    expect(said).toEqual([true]);
  });
});
