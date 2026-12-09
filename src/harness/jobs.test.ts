// The jobs thread's daemon half (`jobs.ts`, scale step 1): a client's picture is checked and written on the thread, and
// while one of a folder's is written the newest asked since waits in its place — one in between is never written
// (design 4.3: "screen frames: keep the newest only"). A finished task's tape is made there, and read there before a
// pane pages it: the loop neither compresses nor decompresses one.
import { describe, expect, it, vi } from 'vitest';
import { blank } from '../core/cell.js';
import { lastScreen } from '../core/screen-cache.js';
import type { Stamped } from '../core/events.js';
import { seedStore } from '../memory/fixture.js';
import { frameOff, tapeOff, warmTape } from './jobs.js';

// The questions put to the thread by kind, and the tapes this process compressed or decompressed itself.
const counted = vi.hoisted(() => ({ asked: new Map<string, number>(), zstd: { compressed: 0, decompressed: 0 } }));
vi.mock('../workers/thread-hub.js', async (load) => (await import('../workers/thread-fixture.js')).threadAsksCounted(load<typeof import('../workers/thread-hub.js')>, counted.asked));
vi.mock(import('node:zlib'), async (importOriginal) => (await import('../memory/zstd-fixture.js')).zstdCounted(importOriginal, counted.zstd));
const { asked, zstd } = counted;
const onLoop = (): number => zstd.compressed + zstd.decompressed;

const picture = (ch: string): string => JSON.stringify({ cols: 1, rows: 1, cells: [{ ...blank(''), ch }] });

describe("a client's picture", () => {
  it('is written on the thread, and of three sent at once the newest is kept and the middle one never written', async () => {
    const at = { folder: '/a/jobs/folder', theme: 'bone', depth: 'truecolor' as const };
    const before = asked.get('frame') ?? 0;
    const kept = await Promise.all(['A', 'B', 'C'].map((ch) => frameOff({ ...at, frame: picture(ch) })));
    expect(kept.every((r) => r.ok)).toBe(true);
    expect((asked.get('frame') ?? 0) - before).toBe(2);
    expect(lastScreen({ ...at, cols: 1, rows: 1 })?.cells[0]?.ch).toBe('C');
  });
});

describe("a finished task's tape", () => {
  it('is made on the thread, and read there before a pane pages it: the loop compresses and decompresses nothing', async () => {
    const store = seedStore([]);
    const tool = (seq: number): Stamped => ({ type: 'worker.tool', taskId: '543', workerId: 'w', name: 'Read', input: {}, parent: null, id: `c${String(seq)}`, seq, at: seq, repo: '/r' });
    for (let seq = 1; seq <= 300; seq += 1) store.appendEvent(tool(seq));
    const before = onLoop();
    const read = store.sealRead('543');
    if (!read.ok || read.value === null) throw new Error('nothing to seal');
    const made = await tapeOff({ taskId: '543', had: read.value.had, moving: read.value.moving });
    if (!made.ok) throw new Error(made.error);
    expect(store.sealWrite(read.value, made.value).ok).toBe(true);
    await warmTape(store, '543');
    expect(store.decodedNow('543')).toBe(true);
    const page = store.events('543', 50, ['worker.tool']);
    expect(page.ok && page.value.map((e) => e.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 251 + i));
    expect(onLoop() - before).toBe(0);
    store.close();
  });
});
