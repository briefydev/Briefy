// The CLI versions proved on this machine, kept in one file of the home (`proven-versions.ts`; the owner, 2026-11-28).
import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failedHere, keepFailed, keepProven, provenHere, workedOn, WORK_PROVES } from './proven-versions.js';

const DAY_MS = 86_400_000;
const file = (): string => join(mkdtempSync(join(tmpdir(), 'briefy-proven-')), 'proven-cli.json');
const ON = { route: 'some-route', version: '9.9.9' };

describe('the CLI versions proved on this machine', () => {
  it('holds none until one is kept, and then says how and when — for that route and version alone', async () => {
    const at = file();
    expect(await provenHere(ON.route, ON.version, at)).toBeNull();
    await keepProven({ ...ON, by: 'check', at: 100 }, at);
    expect(await provenHere(ON.route, ON.version, at)).toEqual({ at: 100, by: 'check' });
    expect([await provenHere(ON.route, '9.9.10', at), await provenHere('another-route', ON.version, at)]).toEqual([null, null]);
  });

  it('keeps a control that did not hold until the version is proved, due a new check after a day', async () => {
    const at = file(), BROKEN = 'a stop did not end its turn';
    await keepFailed({ ...ON, why: BROKEN, at: 1000 }, at);
    expect(await failedHere({ ...ON, now: 1000 + DAY_MS - 1 }, at)).toEqual({ why: BROKEN, held: true, due: false });
    expect(await failedHere({ ...ON, now: 1000 + DAY_MS }, at)).toEqual({ why: BROKEN, held: true, due: true });
    // A fresh read, 2026-12-08: a check that proves nothing never takes its place. It stands, from that check on.
    await keepFailed({ ...ON, why: 'the CLI did not try', at: 1000 + DAY_MS, forMs: 100 }, at);
    expect(await failedHere({ ...ON, now: 1000 + DAY_MS + 100 }, at)).toEqual({ why: BROKEN, held: true, due: false });
  });

  it('keeps a check that proved nothing only as long as it says, holding no task, and a proof takes every failure away', async () => {
    const at = file();
    await keepFailed({ ...ON, why: 'the CLI did not try', at: 5000, forMs: 100 }, at);
    expect([await failedHere({ ...ON, now: 5099 }, at), await failedHere({ ...ON, now: 5100 }, at)]).toEqual([{ why: 'the CLI did not try', held: false, due: false }, null]);
    await keepFailed({ ...ON, why: 'a stop did not end its turn', at: 1000 }, at);
    // A proof takes the failure away with it.
    await keepProven({ ...ON, by: 'check', at: 2000 }, at);
    expect(await failedHere({ ...ON, now: 2001 }, at)).toBeNull();
  });

  it('proves a version by attended work at the third task that held, once, counting tasks that end together', async () => {
    const at = file();
    // All asked at once, as tasks that verify together ask: each is counted, none lost to another's write.
    const held = await Promise.all(Array.from({ length: WORK_PROVES + 1 }, (_, n) => workedOn({ ...ON, at: n }, at)));
    expect(held).toEqual([false, false, true, false]);
    expect(await provenHere(ON.route, ON.version, at)).toEqual({ at: WORK_PROVES - 1, by: 'work' });
  });

  it('never proves by work a version whose control was seen broken', async () => {
    const at = file();
    await keepFailed({ ...ON, why: 'a command wrote outside its sandbox', at: 1 }, at);
    for (let n = 0; n <= WORK_PROVES; n += 1) expect(await workedOn({ ...ON, at: 2 + n }, at)).toBe(false);
    expect(await provenHere(ON.route, ON.version, at)).toBeNull();
  });

  it('reads a file it cannot parse as no proof at all, never as proved', async () => {
    const at = file();
    writeFileSync(at, '{ not json');
    expect(await provenHere(ON.route, ON.version, at)).toBeNull();
    await keepProven({ ...ON, by: 'work', at: 5 }, at);
    expect(JSON.parse(readFileSync(at, 'utf8'))).toEqual({ proven: { 'some-route 9.9.9': { at: 5, by: 'work' } }, failed: {}, worked: {} });
  });
});
