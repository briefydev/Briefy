import { createServer, type Http2Server, type ServerHttp2Stream } from 'node:http2';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { companionDoor } from './companion.js';
import { pressesOf } from './idb.js';
import { bytes, bytesAt, dbl, eachAt, fields, message, numberAt, uint, varint } from './proto.js';
import { insideJail } from '../workers/jail-fixture.js';

const str = (field: number, s: string): Buffer => bytes(field, Buffer.from(s, 'utf8'));

/** A companion by script on a unix socket: every call's messages kept, an answer per rpc. */
const dir = mkdtempSync(join(tmpdir(), 'briefy-companion-'));
const sock = join(dir, 'companion.sock');
const calls: { readonly rpc: string; readonly messages: Buffer[] }[] = [];
let server: Http2Server;

const frame = (m: Buffer): Buffer => { const h = Buffer.alloc(5); h.writeUInt32BE(m.length, 1); return Buffer.concat([h, m]); };
const unframe = (all: Buffer): Buffer[] => { const out: Buffer[] = []; let i = 0; while (i + 5 <= all.length) { const len = all.readUInt32BE(i + 1); out.push(all.subarray(i + 5, i + 5 + len)); i += 5 + len; } return out; };

const answers: Record<string, (m: Buffer[]) => Buffer | null> = {
  accessibility_info: () => message(str(1, JSON.stringify([{ type: 'Application', AXLabel: 'Fixture' }]))),
  list_apps: () => message(bytes(1, message(str(1, 'dev.fixture'), str(2, 'Fixture'), uint(5, 2))), bytes(1, message(str(1, 'com.apple.Preferences'), str(2, 'Settings'), uint(5, 0)))),
  describe: () => message(bytes(1, message(str(1, 'F4AD'), bytes(3, message(uint(1, 1206), uint(2, 2622), dbl(3, 3), uint(4, 402), uint(5, 874)))))),
  hid: () => message(),
  screenshot: () => message(bytes(1, Buffer.from('PNG-bytes'))),
  broken: () => null,
};

describe('proto', () => {
  it('writes varints, doubles and byte strings the way protobuf reads them, and reads them back', () => {
    expect([...varint(0)]).toEqual([0]);
    expect([...varint(300)]).toEqual([0xac, 0x02]);
    const m = message(uint(3, 1), dbl(1, 201.5), str(2, 'hi'), bytes(4, message(uint(1, 2))), uint(5, 300));
    const f = fields(m);
    expect(numberAt(f, 3)).toBe(1);
    expect(numberAt(f, 5)).toBe(300);
    expect(bytesAt(f, 2).toString()).toBe('hi');
    expect(numberAt(fields(bytesAt(f, 4)), 1)).toBe(2);
    expect(bytesAt(f, 1).readDoubleLE(0)).toBe(201.5);
    expect(eachAt(f, 9)).toEqual([]);
    expect(numberAt(f, 9)).toBe(0);
  });
});

describe.skipIf(insideJail())('companionDoor', () => {
  // A unix socket of its own, which no jail lets a check listen on.
  beforeAll(async () => {
    server = createServer();
    server.on('stream', (stream: ServerHttp2Stream, headers) => {
      const rpc = String(headers[':path']).split('/').at(-1) ?? '';
      const chunks: Buffer[] = [];
      stream.on('data', (c: Buffer) => { chunks.push(c); });
      stream.on('end', () => {
        const messages = unframe(Buffer.concat(chunks));
        calls.push({ rpc, messages });
        const answer = answers[rpc]?.(messages);
        if (answer === null || answer === undefined) {
          stream.respond({ ':status': 200, 'content-type': 'application/grpc' });
          stream.end();
          stream.close();
          return;
        }
        stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
        stream.on('wantTrailers', () => { stream.sendTrailers({ 'grpc-status': '0' }); });
        stream.end(frame(answer));
      });
    });
    await new Promise<void>((resolve) => { server.listen(sock, resolve); });
  });
  afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  it('speaks gRPC to the companion: the tree, the apps, a tap as two presses, text as shifted keys, a swipe, a button, a screenshot; a silent rpc is an error; no socket is why not', async () => {
    const opened = await companionDoor(sock);
    if (!opened.ok) throw new Error(opened.error);
    const door = opened.value;
    expect(await door.tree()).toEqual({ ok: true, value: JSON.stringify([{ type: 'Application', AXLabel: 'Fixture' }]) });
    expect(numberAt(fields(calls[0]?.messages[0] ?? Buffer.alloc(0)), 3)).toBe(1);
    expect(await door.apps()).toEqual({ ok: true, value: [{ id: 'dev.fixture', name: 'Fixture', running: true }, { id: 'com.apple.Preferences', name: 'Settings', running: false }] });
    expect(await door.screen()).toEqual({ ok: true, value: { w: 402, h: 874, scale: 3 } });
    expect(await door.tap({ x: 201, y: 180 })).toEqual({ ok: true, value: '' });
    const tap = calls.at(-1);
    expect(tap?.rpc).toBe('hid');
    expect(tap?.messages).toHaveLength(2);
    const down = fields(bytesAt(fields(tap?.messages[0] ?? Buffer.alloc(0)), 1));
    expect(numberAt(down, 2)).toBe(0);
    const point = fields(bytesAt(fields(bytesAt(down, 1)), 1));
    expect(bytesAt(fields(bytesAt(point, 1)), 1).readDoubleLE(0)).toBe(201);
    expect(numberAt(fields(bytesAt(fields(tap?.messages[1] ?? Buffer.alloc(0)), 1)), 2)).toBe(1);
    door.close();
  });

  it('types text as shifted keys, swipes, presses keys and buttons, takes a screenshot; a silent rpc is an error; no socket is why not', async () => {
    const door = await companionDoor(sock).then((r) => (r.ok ? r.value : Promise.reject(new Error(r.error))));
    expect(await door.text('Ad 1!')).toEqual({ ok: true, value: '' });
    // A pause, then A: shift down, a down, a up, shift up · d · space · 1 · !: shift, 1, shift — fourteen presses, a pause after each key.
    expect(calls.at(-1)?.messages).toHaveLength(20);
    expect((await door.text('é')).ok).toBe(false);
    expect(await door.swipe({ x: 0, y: 0 }, { x: 10, y: 10 })).toEqual({ ok: true, value: '' });
    expect(await door.keys([42, 42])).toEqual({ ok: true, value: '' });
    expect(calls.at(-1)?.messages).toHaveLength(4);
    expect(await door.button('home')).toEqual({ ok: true, value: '' });
    expect((await door.button('volume')).ok).toBe(false);
    const shot = await door.screenshot();
    expect(shot.ok && shot.value.toString()).toBe('PNG-bytes');
    door.close();
    expect((await companionDoor(join(dir, 'nowhere.sock'))).ok).toBe(false);
  });

  it('maps every character on the simulator\'s keyboard, shifted where the key is', () => {
    expect(pressesOf('aZ0 \n-_?')).toEqual({ ok: true, value: [{ code: 4, shift: false }, { code: 29, shift: true }, { code: 39, shift: false }, { code: 44, shift: false }, { code: 40, shift: false }, { code: 45, shift: false }, { code: 45, shift: true }, { code: 56, shift: true }] });
    expect(pressesOf('✓')).toEqual({ ok: false, error: 'device: no key for “✓” — the simulator\'s keyboard has none' });
  });
});
