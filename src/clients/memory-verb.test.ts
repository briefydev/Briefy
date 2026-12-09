// `briefy memory import` (scale step 4, one writer; the owner 2026-10-22: "Through the daemon"): while a daemon runs, the
// file goes to it and this process never opens the store; with none, this process imports straight into the store.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { describe, expect } from 'vitest';
import { paths } from '../core/paths.js';
import { encode, request } from '../core/rpc.js';
import { tempDir } from '../workers/fixture.js';
import { onSocket } from '../workers/jail-fixture.js';
import { memoryVerb } from './memory-verb.js';

const LINES = `${JSON.stringify({ kind: 'rule', text: 'never touch the vendor folder' })}\n`;

describe('briefy memory import', () => {
  onSocket('goes to the running daemon, which writes it; this process opens no store', async () => {
    mkdirSync(paths.home, { recursive: true });
    rmSync(paths.db, { force: true });
    const asked: unknown[] = [];
    // The daemon's one answer to the call, line by line as the wire is.
    const daemon = createServer((socket) => {
      createInterface({ input: socket }).on('line', (line) => {
        const r = request.parse(JSON.parse(line));
        asked.push([r.method, r.params]);
        socket.write(encode({ id: r.id, result: { kept: 1, skipped: 0, bad: 0, refused: [] } }));
      });
    });
    await new Promise<void>((resolve) => { daemon.listen(paths.socket, resolve); });
    try {
      const file = join(await tempDir(), 'memories.jsonl');
      writeFileSync(file, LINES);
      const done = await memoryVerb('import', file);
      expect([done.ok ? done.value : done.error, asked, existsSync(paths.db)]).toEqual(['kept 1 · already here 0 · not a memory 0\n', [['memory.import', { text: LINES }]], false]);
    } finally { daemon.close(); }
  });
});
