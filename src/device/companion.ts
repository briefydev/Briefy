// The companion door (T22): gRPC to `idb_companion` on its unix socket, by hand — Node's own HTTP/2, the five-
// byte gRPC frame, protobuf from `proto.ts` — because a tap through the Python CLI is a process start and a
// tap through the socket is two milliseconds, and the whole point of the phone's hands is a tester's speed
// (owner, 2026-09-18: "extremely slow"). Six calls: the tree, the apps, HID (a stream of presses and swipes:
// a tap, a swipe, a key, a character shifted or not, a button, the pause between two keys), a screenshot.
// The socket is idb's; the companion is idb's; only the client is ours.
import { connect as http2Connect, type ClientHttp2Session } from 'node:http2';
import { createConnection } from 'node:net';
import { err, ok, type Result } from '../core/result.js';
import { pressesOf, SHIFT, type IdbDoor } from './idb.js';
import type { Point } from './platform.js';
import { bytes, bytesAt, dbl, eachAt, fields, message, numberAt, uint } from './proto.js';

const SERVICE = '/idb.CompanionService/';
const FRAME_HEAD = 5;
const FRAME_LENGTH_AT = 1;
const OK_STATUS = '0';
const CALL_MS = 15_000;
/** `AccessibilityInfoRequest.format = NESTED`, `ScreenshotRequest.format = PNG`. */
const NESTED = 1;
const PNG = 0;
const FORMAT_FIELD = 3;
const RUNNING = 2;
const DOWN = 0;
const UP = 1;
const BUTTONS: Readonly<Record<string, number>> = { apple_pay: 0, home: 1, lock: 2, side: 3, siri: 4 };
/** The gaps between keys, paced by the companion inside the one stream — a React Native field re-renders on
 *  every change and drops the keys that land meanwhile: at 20 ms "the quick brown fox" came out "The yuck
 *  brown fox", at 40 ms whole, and the key after the first was lost until the first was given 200 ms — the
 *  field's first render on focus is its slowest (2026-09-18, the fixture on iOS 26). Fifty a key is twice
 *  as fast as a person types and loses nothing. */
const KEY_GAP_S = 0.05;
const FIRST_KEY_GAP_S = 0.2;

type Reply = { readonly status: string; readonly messages: readonly Buffer[] };

/** One gRPC frame: no compression, the length, the message. */
const framed = (m: Buffer): Buffer => {
  const head = Buffer.alloc(FRAME_HEAD);
  head.writeUInt32BE(m.length, FRAME_LENGTH_AT);
  return Buffer.concat([head, m]);
};

const unframed = (all: Buffer): readonly Buffer[] => {
  const out: Buffer[] = [];
  let i = 0;
  while (i + FRAME_HEAD <= all.length) {
    const len = all.readUInt32BE(i + FRAME_LENGTH_AT);
    out.push(all.subarray(i + FRAME_HEAD, i + FRAME_HEAD + len));
    i += FRAME_HEAD + len;
  }
  return out;
};

/** One call: the messages sent as a stream (one for a unary call), the answer's messages and its status. */
const call = (session: ClientHttp2Session, rpc: string, messages: readonly Buffer[]): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const req = session.request({ ':method': 'POST', ':path': `${SERVICE}${rpc}`, ':scheme': 'http', ':authority': 'idb', 'content-type': 'application/grpc', te: 'trailers' });
    const chunks: Buffer[] = [];
    let status = '';
    const word = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(String).join(' ') : '');
    const statusOf = (h: Record<string, unknown>): void => {
      if (h['grpc-status'] !== undefined) status = `${word(h['grpc-status'])}${h['grpc-message'] === undefined ? '' : ` ${word(h['grpc-message'])}`}`;
    };
    req.setTimeout(CALL_MS, () => { req.close(); reject(new Error(`the companion did not answer ${rpc} in time`)); });
    req.on('response', statusOf);
    req.on('trailers', statusOf);
    req.on('data', (c: Buffer) => { chunks.push(c); });
    req.on('end', () => { resolve({ status, messages: unframed(Buffer.concat(chunks)) }); });
    req.on('error', reject);
    for (const m of messages) req.write(framed(m));
    req.end();
  });

/** The field numbers of `idb.proto`: `Point {x=1, y=2}`; `HIDEvent {press=1 | swipe=2}`; `HIDPress {action=1,
 *  direction=2}`; `HIDPressAction {touch=1 | button=2 | key=3}`; `HIDTouch {point=1}`; `HIDButton {button=1}`;
 *  `HIDKey {keycode=1}`; `HIDSwipe {start=1, end=2}`. */
const F = { x: 1, y: 2, press: 1, swipe: 2, delay: 3, action: 1, direction: 2, touch: 1, button: 2, key: 3, point: 1, kind: 1, keycode: 1, start: 1, end: 2, seconds: 1 } as const;
const point = (p: Point): Buffer => message(dbl(F.x, p.x), dbl(F.y, p.y));
const press = (action: Buffer, direction: number): Buffer => bytes(F.press, message(bytes(F.action, action), uint(F.direction, direction)));
const touch = (p: Point): Buffer => bytes(F.touch, bytes(F.point, point(p)));
const button = (kind: number): Buffer => bytes(F.button, uint(F.kind, kind));
const key = (code: number): Buffer => bytes(F.key, uint(F.keycode, code));
const swipe = (from: Point, to: Point): Buffer => bytes(F.swipe, message(bytes(F.start, point(from)), bytes(F.end, point(to))));
/** `HIDEvent.delay {duration=1}`: the companion holds the stream for that long. */
const delay = (seconds: number): Buffer => bytes(F.delay, dbl(F.seconds, seconds));
const pressed = (action: Buffer): readonly Buffer[] => [press(action, DOWN), press(action, UP)];

const said = (r: Reply): Result<Buffer, string> => (r.status === OK_STATUS || r.status === '' ? ok(r.messages[0] ?? Buffer.alloc(0)) : err(`device: the companion said ${r.status}`));

const APPS_FIELD = 1;
const APP_ID = 1;
const APP_NAME = 2;
const APP_STATE = 5;
/** `TargetDescriptionResponse.target_description=1 → ScreenDimensions=3 {density=3, width_points=4, height_points=5}`. */
const TARGET = 1;
const DIMENSIONS = 3;
const DENSITY = 3;
const WIDTH_POINTS = 4;
const HEIGHT_POINTS = 5;

/** The door, on an open session. */
const doorOn = (session: ClientHttp2Session): IdbDoor => {
  const ask = async (rpc: string, messages: readonly Buffer[]): Promise<Result<Buffer, string>> => {
    try {
      return said(await call(session, rpc, messages));
    } catch (e: unknown) {
      return err(`device: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const unary = (rpc: string, m: Buffer): Promise<Result<Buffer, string>> => ask(rpc, [m]);
  const hid = async (events: readonly Buffer[]): Promise<Result<string, string>> => {
    const r = await ask('hid', events);
    return r.ok ? ok('') : r;
  };
  return {
    tree: async () => {
      const r = await unary('accessibility_info', message(uint(FORMAT_FIELD, NESTED)));
      return r.ok ? ok(bytesAt(fields(r.value), 1).toString('utf8')) : r;
    },
    screen: async () => {
      const r = await unary('describe', message());
      if (!r.ok) return r;
      const dims = fields(bytesAt(fields(bytesAt(fields(r.value), TARGET)), DIMENSIONS));
      const density = dims.get(DENSITY)?.[0]?.value;
      return ok({ w: numberAt(dims, WIDTH_POINTS), h: numberAt(dims, HEIGHT_POINTS), scale: density instanceof Buffer ? density.readDoubleLE(0) : 1 });
    },
    apps: async () => {
      const r = await unary('list_apps', message());
      if (!r.ok) return r;
      return ok(eachAt(fields(r.value), APPS_FIELD).map((a) => { const f = fields(a); return { id: bytesAt(f, APP_ID).toString('utf8'), name: bytesAt(f, APP_NAME).toString('utf8'), running: numberAt(f, APP_STATE) === RUNNING }; }));
    },
    tap: (p) => hid(pressed(touch(p))),
    swipe: (from, to) => hid([swipe(from, to)]),
    text: (s) => {
      const presses = pressesOf(s);
      if (!presses.ok) return Promise.resolve(presses);
      return hid([delay(KEY_GAP_S), ...presses.value.flatMap((p, i) => [...(p.shift ? [press(key(SHIFT), DOWN), ...pressed(key(p.code)), press(key(SHIFT), UP)] : pressed(key(p.code))), delay(i === 0 ? FIRST_KEY_GAP_S : KEY_GAP_S)])]);
    },
    keys: (codes) => hid(codes.flatMap((c) => pressed(key(c)))),
    button: (name) => {
      const kind = BUTTONS[name.toLowerCase()];
      return kind === undefined ? Promise.resolve(err(`device: no button called ${name} — ${Object.keys(BUTTONS).join(', ')}`)) : hid(pressed(button(kind)));
    },
    screenshot: async () => {
      const r = await unary('screenshot', message(uint(1, PNG)));
      return r.ok ? ok(bytesAt(fields(r.value), 1)) : r;
    },
    close: () => { session.close(); },
  };
};

/** The door on the companion's socket, or why not: the socket refused, or the companion silent. */
export const companionDoor = (socketPath: string): Promise<Result<IdbDoor, string>> =>
  new Promise((resolve) => {
    const session = http2Connect('http://idb', { createConnection: () => createConnection(socketPath) });
    session.once('error', (e: Error) => { resolve(err(`the companion at ${socketPath} could not be reached — ${e.message}`)); });
    session.once('connect', () => {
      session.on('error', () => undefined);
      resolve(ok(doorOn(session)));
    });
  });
