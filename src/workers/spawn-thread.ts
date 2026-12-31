// The process thread (design §4.1, "a thin main loop"): a process is started here, beside the daemon's loop. Starting
// one is a system call that holds the thread that makes it, and on a loaded machine it held the daemon's loop for
// hundreds of milliseconds each time — E171 at load 14–25 (2026-10-28): a 3.8 s hold, 62% of it git's starts
// (`core/git-output.ts`). A database of another program's is read here too. Plain data in, plain data out (`spawn-wire.ts`).
import { execFile } from 'node:child_process';
import { openTheirs } from '../memory/db.js';
import { serveThread } from './thread-serve.js';
import type { FromSpawn, Rows, Run, ToSpawn } from './spawn-wire.js';

/** `execFile`'s own error, as plain data: what failed, and the streams it had. */
const failedOf = (e: Error & { readonly code?: string | number; readonly killed?: boolean; readonly signal?: string | null }): NonNullable<Extract<FromSpawn, { t: 'ran' }>['failed']> => ({
  message: e.message,
  ...(e.code === undefined ? {} : { code: e.code }),
  ...(e.killed === undefined ? {} : { killed: e.killed }),
  ...(e.signal === undefined || e.signal === null ? {} : { signal: e.signal }),
});

/** The records a caller asked to keep (`spawn-wire.ts keep`), as the process wrote them; everything where none was asked. */
const kept = (stdout: string, keep: string | undefined): string => {
  if (keep === undefined) return stdout;
  const wanted = new RegExp(keep, 'su');
  return stdout.split('\0').filter((record) => wanted.test(record)).join('\0');
};

const ran = (k: number, r: Run, signal: AbortSignal): Promise<FromSpawn> =>
  new Promise((resolve) => {
    let result: FromSpawn | undefined;
    const child = execFile(r.file, [...r.args], { signal, killSignal: 'SIGKILL', encoding: r.encoding ?? 'utf8', env: { ...r.env }, ...(r.cwd === undefined ? {} : { cwd: r.cwd }), ...(r.maxBuffer === undefined ? {} : { maxBuffer: r.maxBuffer }), ...(r.timeout === undefined ? {} : { timeout: r.timeout }) }, (e, stdout, stderr) => {
      result = { k, t: 'ran', stdout: e === null ? kept(stdout, r.keep) : stdout, stderr, ...(e === null ? {} : { failed: failedOf(e) }) };
    });
    // Abort's callback may precede exit. Keep the request owned until the child's pipes and process close.
    child.once('close', () => { resolve(result ?? { k, t: 'failed', why: 'the process closed without a result' }); });
    // A process that exits before reading breaks the pipe, and an unheard stream error ends the thread.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(r.input);
  });

const rowsOf = ({ path, sql, of }: Rows): readonly unknown[] => {
  const db = openTheirs(path);
  try { return db.prepare(sql).all(...of); } finally { db.close(); }
};

const running = new Map<number, AbortController>();
serveThread(async (m: ToSpawn): Promise<FromSpawn | undefined> => {
  if ('stop' in m) { running.get(m.k)?.abort(); return undefined; }
  if ('rows' in m) return { k: m.k, t: 'rows', rows: rowsOf(m.rows) };
  const controller = new AbortController();
  running.set(m.k, controller);
  return ran(m.k, m.run, controller.signal).finally(() => { running.delete(m.k); });
});
