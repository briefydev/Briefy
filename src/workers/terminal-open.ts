// A program on a pseudo-terminal in the jail, its screen read on the terminals' thread (rooms task row 3): what a
// worker's terminal (`pty-worker.ts`) and a room (`room-terminal.ts`) both are. One place spawns it, ticks its screen
// to the clients and answers the pane's questions of it, so the two can never drift apart.
import { PTY } from '../core/budgets.js';
import type { Size } from '../core/cell.js';
import type { EventBus } from '../core/events.js';
import { err, type Result } from '../core/result.js';
import { DARK_GROUND, type Ground } from '../core/vt-talk.js';
import type { Capability, SpawnOptions, WorkerScreen } from './adapter.js';
import { spawnPty, type Pty, type PtyOptions } from './pty.js';
import { roomVt, type RoomVt } from './room-vt.js';
import type { Signs } from './vt-thread.js';

/** A program as a worker's terminal and a room both run it: its command and environment, and where its hooks write
 *  their events — inside the jail's writable set, outside the worktree. */
export type TerminalProgram = {
  readonly capability: Capability;
  readonly file: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly factsDir: string;
  /** Keys a CLI must hold itself: removed before its output reaches a tape, screen or room news. */
  readonly secrets?: readonly string[];
};

export type OpenTerminal = Pick<PtyOptions, 'file' | 'args' | 'cwd' | 'env' | 'jail'> & Pick<SpawnOptions, 'tape'> & Pick<TerminalProgram, 'secrets'> & {
  readonly workerId: string;
  readonly bus: EventBus;
  readonly ground?: Ground;
  /** The program wrote something. */
  readonly onData?: () => void;
  /** Its screen moved, and what it told its terminal with the move (`vt-thread.ts Signs`). */
  readonly moved?: (signs: Signs) => void;
  readonly onExit: (code: number | null, said: string) => void;
};

export type Opened = {
  readonly pty: Result<Pty, string>;
  readonly vt: RoomVt;
  readonly screen: WorkerScreen;
  /** How many times its screen has moved: none yet is a program that has drawn nothing. */
  readonly moves: () => number;
  /** The program killed. Its screen stays to be looked at: the last frame is kept as the thread lets it go. */
  readonly close: () => Promise<void>;
};

/** Same-width masking keeps terminal columns intact; an empty secret must never match between every character. */
export const maskText = (text: string, secrets: readonly string[]): string =>
  secrets.reduce((safe, secret) => secret === '' ? safe : safe.replaceAll(secret, '*'.repeat(secret.length)), text);

/** Keep only a possible key prefix between reads, so a split key never reaches the tape or terminal interpreter. */
const maskedOutput = (secrets: readonly string[]): { readonly read: (bytes: string) => string; readonly end: () => string } => {
  let pending = '';
  return {
    read: (bytes) => {
      const safe = maskText(pending + bytes, secrets);
      let held = 0;
      for (const secret of secrets) {
        for (let length = Math.min(secret.length - 1, safe.length); length > held; length -= 1) {
          if (safe.endsWith(secret.slice(0, length))) {
            held = length;
            break;
          }
        }
      }
      pending = held === 0 ? '' : safe.slice(-held);
      return safe.slice(0, safe.length - held);
    },
    end: () => {
      const safe = '*'.repeat(pending.length);
      pending = '';
      return safe;
    },
  };
};

export const openTerminal = (o: OpenTerminal): Opened => {
  let size: Size = { cols: PTY.cols, rows: PTY.rows };
  let moves = 0;
  let exited = false;
  const secrets = o.secrets ?? [];
  const output = maskedOutput(secrets);
  /** One `worker.screen` per tick, however many chunks arrived: the client refetches what changed, never the bytes. */
  const vt = roomVt({
    size,
    ground: o.ground ?? DARK_GROUND,
    moved: (signs) => {
      moves += 1;
      o.bus.emit({ type: 'worker.screen', workerId: o.workerId, seq: moves });
      o.moved?.(signs);
    },
  });
  const read = (bytes: string): void => {
    if (bytes === '') return;
    o.tape?.(bytes);
    vt.read(bytes);
    o.onData?.();
  };
  const spawned = spawnPty({
    file: o.file,
    args: o.args,
    cwd: o.cwd,
    env: o.env,
    jail: o.jail,
    size,
    onData: (bytes) => {
      read(output.read(bytes));
    },
    onExit: (code, said) => {
      exited = true;
      read(output.end());
      o.onExit(code, maskText(said, secrets));
    },
  });
  const pty = spawned.ok ? spawned : err(maskText(spawned.error, secrets));
  if (pty.ok) vt.into(pty.value);
  const screen: WorkerScreen = {
    get size() {
      return size;
    },
    resize: (next) => {
      // The grid follows only a size the program was told (R20 review: a resize before the tty was known skewed the two).
      if (!pty.ok || exited || !pty.value.resize(next)) return false;
      vt.resize(next);
      size = next;
      return true;
    },
    frame: vt.frame,
    view: vt.view,
    // The control lane: a key goes into the program from here, never behind the thread's reading.
    type: (bytes) => {
      if (!pty.ok) return;
      vt.typed();
      pty.value.write(bytes);
    },
    live: () => pty.ok && !exited,
  };
  const close = async (): Promise<void> => {
    if (pty.ok) await pty.value.kill();
    read(output.end());
    await vt.close();
  };
  return { pty, vt, screen, moves: () => moves, close };
};
