// Throwaway: the time of one saved receipt, and of other readings of the same index, on this machine's SQLite.
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/memory/db.js';
import { openStore } from '../src/memory/store.js';
import { EVENTS_BY_RECEIPT, PRUNE_RECEIPTS } from '../src/memory/store-receipts.js';

const REF = EVENTS_BY_RECEIPT.slice(EVENTS_BY_RECEIPT.indexOf('ON events (') + 11, EVENTS_BY_RECEIPT.indexOf(') WHERE '));
const NOW = `SELECT ${REF} FROM events WHERE ${REF} IS NOT NULL`;
if (!PRUNE_RECEIPTS.includes(NOW)) throw new Error('the reading is not in the statement');
const NOT_IN = PRUNE_RECEIPTS.slice(PRUNE_RECEIPTS.indexOf('key NOT IN ('), PRUNE_RECEIPTS.indexOf(' ORDER BY (key = ?)'));
const OTHER = NOT_IN.slice(NOT_IN.indexOf('UNION SELECT') + 6, NOT_IN.lastIndexOf(')'));
const readings: Record<string, string> = {
  now: PRUNE_RECEIPTS,
  indexedBy: PRUNE_RECEIPTS.replace(NOW, `SELECT ${REF} FROM events INDEXED BY events_receipt WHERE ${REF} IS NOT NULL`),
  range: PRUNE_RECEIPTS.replace(NOW, `SELECT ${REF} FROM events WHERE ${REF} > ''`),
  perReceipt: PRUNE_RECEIPTS.replace(NOT_IN, `NOT EXISTS (SELECT 1 FROM events INDEXED BY events_receipt WHERE ${REF} = +receipts.key) AND key NOT IN (${OTHER})`),
};
const ms = (work: () => void): number => { const t = performance.now(); work(); return (performance.now() - t); };
const middle = (all: number[]): string => { const s = all.toSorted((a, b) => a - b); return `median ${(s[s.length >> 1] ?? 0).toFixed(1)} ms, most ${(s.at(-1) ?? 0).toFixed(1)} ms`; };
const root = mkdtempSync(join(tmpdir(), 'receipt-times-'));
for (const kb of [2, 40]) {
  const path = join(root, `${String(kb)}.sqlite`), opened = openStore(path);
  if (!opened.ok) throw opened.error;
  const store = opened.value, raw = openDb(path);
  if (kb === 2) console.log(`SQLite ${String(raw.prepare('SELECT sqlite_version() AS v').get()?.['v'])} on ${process.platform} ${process.arch}`);
  const event = raw.prepare('INSERT INTO events (seq, at, type, body) VALUES (?, ?, ?, ?)'), receipt = raw.prepare('INSERT INTO receipts (key, repo, tree, head, name, at, body) VALUES (?, ?, ?, ?, ?, ?, ?)');
  raw.exec('BEGIN');
  for (let i = 1; i <= 20_000; i += 1) {
    const done = i % 10 === 0;
    event.run(i, i, done ? 'task.done' : 'task.alert', JSON.stringify({ type: done ? 'task.done' : 'task.alert', taskId: `t${String(i % 400)}`, text: 'x'.repeat(1024 * (done ? kb : 2)), ...(done ? { completion: { receipt: `r${String(i)}` } } : {}) }));
    if (done) receipt.run(`r${String(i)}`, '/r', 't', 'h', 'task-completion', i, '{}');
    if (done) receipt.run(`free${String(i)}`, '/r', 't', 'h', 'test', i, '{}');
  }
  raw.exec('COMMIT');
  const saves = Array.from({ length: 21 }, (_, i) => ms(() => { const kept = store.keepReceipt({ key: `new${String(i)}`, repo: '/r', tree: 't', head: 'h', name: 'test', at: 100_000 + i, body: '{}' }); if (!kept.ok) throw kept.error; }));
  console.log(`\n${String(kb)} KB bodies · 20,000 events, 2,000 name a receipt\n  keepReceipt: ${middle(saves)}`);
  let at = 200_000;
  for (const [name, sql] of Object.entries(readings)) {
    try {
      const plan = raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('k', 2000).map((r) => String(r['detail'])).filter((s) => /\bevents\b/.test(s));
      const run = raw.prepare(sql);
      const times = Array.from({ length: 11 }, () => { at += 1; receipt.run(`x${String(at)}`, '/r', 't', 'h', 'test', at, '{}'); return ms(() => { run.run(`x${String(at)}`, 2000); }); });
      console.log(`  ${name}: ${middle(times)} · left ${String(raw.prepare('SELECT count(*) AS n FROM receipts').get()?.['n'])} · ${plan.join(' | ')}`);
    } catch (e) { console.log(`  ${name}: ${String(e)}`); }
  }
  if (kb === 40) for (const sql of [NOW, NOW.replace('IS NOT NULL', "> ''")]) for (const r of raw.prepare(`EXPLAIN ${sql}`).all()) console.log(`    ${[r['addr'], r['opcode'], r['p1'], r['p2'], r['p3'], r['p4']].map(String).join(' ').slice(0, 110)}`);
  raw.close(); store.close();
  // A closed connection keeps the file while its statements live, so the index is made on a copy.
  for (const end of ['', '-wal']) copyFileSync(`${path}${end}`, `${path}.copy${end}`);
  const fresh = openDb(`${path}.copy`);
  fresh.exec('DROP INDEX events_receipt');
  console.log(`  the index made again: ${ms(() => { fresh.exec(EVENTS_BY_RECEIPT); }).toFixed(0)} ms`);
  fresh.close();
}
rmSync(root, { recursive: true, force: true });
