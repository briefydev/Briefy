// A room test's teardown (S191): whatever it started ends, even when the test failed before it learned a PID.
import { describe, expect, it, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ok } from '../core/result.js';
import { endRooms, holderAt } from './keeper-fixture.js';
import { keeperPeer } from './keeper-peer.js';
import { placeOf, PROTOCOL } from './keeper-place.js';
import { tempDir, until } from './fixture.js';
import { ended, onHost, signalPid } from './jail-fixture.js';

const WAIT_MS = 5_000;
const sleeper = (file: string, detached = false): ChildProcess => spawn(file, file === process.execPath ? ['-e', 'setInterval(() => {}, 1000)'] : [], { detached, stdio: 'ignore' });
const failedEarly = (home: string, started: Parameters<typeof endRooms>[1]): Promise<void> => (async () => {
  try { throw new Error('failed before it read a PID'); } finally { await endRooms(home, started); }
})();

describe('room test teardown', () => {
  it('refuses unsafe pids without sending a signal and treats them as already ended', () => {
    const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
    try {
      for (const pid of [undefined, 0, 1, NaN, -2, 2.5, Infinity]) {
        expect(() => signalPid(pid, 'SIGKILL')).toThrow(RangeError);
        expect(ended(pid)).toBe(true);
      }
      expect(kill).not.toHaveBeenCalled();
      expect(signalPid(process.pid, 0)).toBe(true);
      expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, 0);
    } finally { kill.mockRestore(); }
  });
  onHost('kills the holder named in its pid file and every child, though the test never read a PID', async () => {
    const home = join(await tempDir(), 'home');
    mkdirSync(home);
    const holder = sleeper(process.execPath, true);
    const owner = sleeper(process.execPath);
    writeFileSync(placeOf(PROTOCOL, home).pid, String(holder.pid));
    try {
      await expect(failedEarly(home, { children: [owner, null], clis: [] })).rejects.toThrow('failed before it read a PID');
      expect(await until(() => ended(holder.pid), WAIT_MS)).toBe(true);
      expect(await until(() => ended(owner.pid), WAIT_MS)).toBe(true);
    } finally { holder.kill('SIGKILL'); owner.kill('SIGKILL'); }
  });
  onHost('asks the holder to close its rooms and kills a CLI found by its script', async () => {
    const root = await tempDir();
    const home = join(root, 'home');
    mkdirSync(home);
    const script = join(root, 'room-cli');
    writeFileSync(script, `#!${process.execPath}\nsetInterval(() => {}, 1000);`);
    chmodSync(script, 0o700);
    const cli = sleeper(script);
    const asked: unknown[] = [];
    const server = await holderAt(home, (socket) => {
      keeperPeer(socket, (method, value) => { asked.push({ method, value }); return Promise.resolve(ok('stopped')); }, () => undefined);
    });
    try {
      expect(await until(() => !ended(cli.pid), WAIT_MS)).toBe(true);
      await expect(failedEarly(home, { children: [], clis: [script] })).rejects.toThrow('failed before it read a PID');
      expect(asked).toEqual([{ method: 'stop', value: { force: true } }]);
      expect(await until(() => ended(cli.pid), WAIT_MS)).toBe(true);
    } finally { server.close(); cli.kill('SIGKILL'); }
  });
});
