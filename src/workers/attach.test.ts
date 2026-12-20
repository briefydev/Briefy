// P1 accept 4 — `^A a` opens the vendor's real terminal **on the session the worker is already having**, and
// Esc closes it again. Only the ends of that are gated here; the picture in between needs a human at a real
// terminal (R27), and the session note says so.
//
//  · the daemon's half: a worker with no terminal open has no screen at all, which is exactly what leaves the
//    pane to Briefy's rendering — and `attach` on a worker whose session cannot be joined says so rather than
//    reporting a success that changes nothing (the hand drive's worst failure: a key that does neither).
//  · the client's half: the key and Esc carry the two calls, so a terminal is never left running behind a pane
//    nobody is looking at.
import { keysCall } from '../core/rpc.js';
import { describe, expect, it } from 'vitest';
import { err, ok } from '../core/result.js';
import { attachControls, screenOfLease } from '../harness/screen.js';
import type { Worker, WorkerScreen } from './adapter.js';
import { attachKey, detach, ptyKeys } from '../ui/keymap-cockpit.js';
import { keyContext } from '../evals/kit.js';
import type { KeyContext } from '../ui/keymap.js';
import { emptyCockpit } from '../ui/cockpit-tree.js';
import { SCRIPTED } from '../evals/scripted.js';
import { blankScreen } from './fixture.js';

const TASK = '58';

const screen = blankScreen;

/** A worker that can open a terminal on its session, and one that cannot. */
const attachable = (): Pick<Worker, 'attach' | 'detach' | 'screen' | 'capability'> & { readonly opens: () => number } => {
  let open: WorkerScreen | null = null;
  let opens = 0;
  return {
    capability: { ...SCRIPTED, attach: true },
    get screen(): WorkerScreen | undefined {
      return open ?? undefined;
    },
    attach: () => {
      opens += 1;
      open ??= screen();
      return ok(open);
    },
    detach: () => {
      open = null;
    },
    opens: () => opens,
  };
};

describe('the vendor’s terminal, opened on demand', () => {
  it('a headless worker has no picture until you attach, and Briefy draws the pane meanwhile', () => {
    const worker = attachable();
    const before = screenOfLease(TASK, { adapter: 'claude-code', worker });
    expect(before.ok).toBe(false);
    expect(before.ok || before.error).toContain('headless');
    // `^A a` is the whole difference: the same worker, and now there is a screen for the pane to draw.
    expect(attachControls(() => ok(worker)).attach(TASK).ok).toBe(true);
    expect(screenOfLease(TASK, { adapter: 'claude-code', worker }).ok).toBe(true);
    // And Esc takes it away again, back to Briefy's rendering.
    expect(attachControls(() => ok(worker)).detach(TASK).ok).toBe(true);
    expect(screenOfLease(TASK, { adapter: 'claude-code', worker }).ok).toBe(false);
  });

  it('attaching twice finds the terminal already open rather than starting a second one', () => {
    const worker = attachable();
    const controls = attachControls(() => ok(worker));
    controls.attach(TASK);
    controls.attach(TASK);
    expect(worker.opens()).toBe(2);
    expect(worker.screen).toBeDefined();
  });

  it('says so on a worker whose session no terminal can join, instead of reporting a success', () => {
    const noTerminal: Pick<Worker, 'attach' | 'detach'> = {};
    const answer = attachControls(() => ok(noTerminal)).attach(TASK);
    expect(answer.ok).toBe(false);
    expect(answer.ok || answer.error).toContain('no terminal can join');
  });

  it('passes on why there is no worker at all', () => {
    expect(attachControls(() => err('task #58 is not running')).detach(TASK).ok).toBe(false);
  });
});

describe('the keys that open and close it', () => {
  const onWorker = (): KeyContext => {
    const base = keyContext();
    return { ...base, input: 'a', ui: { ...base.ui, selected: TASK, cockpit: emptyCockpit }, rows: [{ ...base.rows[0], taskId: TASK, adapter: 'claude-code', state: 'running' }], terminals: ['claude-code'] };
  };

  it('`^A a` asks the daemon to open the terminal, as well as taking the keys', () => {
    const commands = attachKey(onWorker()) ?? [];
    expect(commands).toContainEqual({ type: 'call', method: 'task.attach', params: { taskId: TASK } });
    expect(commands.some((c) => c.type === 'patch' && c.patch.attached === TASK)).toBe(true);
  });

  /** Attached to the worker's own terminal, whose program pushed `flags`, with one key pressed. */
  const held = (input: string, key: Partial<KeyContext['key']>, flags: number): KeyContext => {
    const base = onWorker();
    return { ...base, input, key: { ...base.key, ...key }, named: key.escape === true ? 'escape' : '', focus: 'pty', attachedScreen: true, attachedKeys: flags, ui: { ...base.ui, attached: TASK, focus: 'pty' } };
  };

  it('sends Esc to the program, as its own CLI gets it — the protocol’s key once it pushed it (rooms task row 2)', () => {
    expect(ptyKeys(held('', { escape: true }, 1))).toEqual([{ type: 'call', method: 'task.keys', params: keysCall(TASK, '\u001b[27u') }]);
    expect(ptyKeys(held('', { escape: true }, 0))).toEqual([{ type: 'call', method: 'task.keys', params: keysCall(TASK, '\u001b') }]);
  });

  it('keeps when you typed, at most once a second, and puts the away lines down at your first key (rooms task row 6)', () => {
    const at = (now: number, ui: Partial<KeyContext['ui']> = {}): KeyContext => {
      const c = held('x', {}, 0);
      return { ...c, now, ui: { ...c.ui, ...ui } };
    };
    expect(ptyKeys(at(5_000))).toContainEqual({ type: 'patch', patch: { typedAt: 5_000 } });
    expect(ptyKeys(at(5_500, { typedAt: 5_000 }))).toHaveLength(1);
    expect(ptyKeys(at(5_500, { typedAt: 5_000, away: { taskId: TASK, lines: ['you asked: x'] } }))).toContainEqual({ type: 'patch', patch: { away: null } });
  });

  it('gives the keys back on ^Q alone', () => {
    expect(ptyKeys(held('q', { ctrl: true }, 1))).toEqual(detach(TASK));
  });

  it('gives them back on the chord keys.json binds to leave instead, and ^Q is the program’s then (rooms task row 4)', () => {
    const rebound = (input: string): KeyContext => {
      const c = held(input, { ctrl: true }, 0);
      return { ...c, ui: { ...c.ui, leave: 'e' } };
    };
    expect(ptyKeys(rebound('e'))).toEqual(detach(TASK));
    expect(ptyKeys(rebound('q'))).toEqual([{ type: 'call', method: 'task.keys', params: keysCall(TASK, '\u0011') }]);
  });

  it('giving the keys back closes it, so no CLI is left running behind a pane nobody is looking at', () => {
    expect(detach(TASK)).toContainEqual({ type: 'call', method: 'task.detach', params: { taskId: TASK } });
    // Nothing to close when nothing was open: the patch alone.
    expect(detach(null)).toHaveLength(1);
  });
});
