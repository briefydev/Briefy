import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateHeapSnapshotForDebugging, heapStats } from 'bun:jsc';
import { writeFileSync } from 'node:fs';
import { liveNow } from './live-count.js';

const line = (file: string): Record<string, number> => Object.fromEntries([...readFileSync(file, 'utf8').matchAll(/^(\w+):\s+(\d+) kB$/gmu)].map((m) => [m[1] ?? '', Math.round(Number(m[2]) / 102.4) / 10]));
/** Test-only: once a minute, what the daemon holds, to `probe.log` in its home. */
export const startProbe = (home: string, collect: () => void): void => {
  const at = join(home, 'probe');
  setInterval(() => {
    if (!existsSync(at)) return;
    const asked = readFileSync(at, 'utf8').trim(), gc = asked !== 'look';
    if (gc) collect();
    const live = liveNow();
    if (asked === 'snap' && !existsSync(join(home, 'heap.json'))) writeFileSync(join(home, 'heap.json'), JSON.stringify(generateHeapSnapshotForDebugging()));
    const m = line('/proc/self/smaps_rollup'), h = heapStats(), mb = (n: number): number => Math.round(n / 104_857.6) / 10;
    const types = Object.entries(h.objectTypeCounts).sort((a, b) => b[1] - a[1]).slice(0, 60);
    appendFileSync(join(home, 'probe.log'), `${JSON.stringify({ at: new Date().toISOString().slice(11, 19), gc, live, rss: m['Rss'], anon: m['Pss_Anon'], file: m['Pss_File'], heap: mb(h.heapSize), capacity: mb(h.heapCapacity), extra: mb(h.extraMemorySize), objects: h.objectCount, types: Object.fromEntries(types) })}\n`);
  }, 60_000).unref();
};
