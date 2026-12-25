// What the `+` form is offered (task row 64): each CLI by the name and mark the screen shows, and — in a folder that is
// not a repo yet — the installed ones greyed, saying why, rather than nothing at all.
import { leftOut } from '../core/left-out.js';
import { ok } from '../core/result.js';
import { asPersonFor } from '../memory/work-origin.js';
import { describe, expect, it } from 'vitest';
import { roomDoors } from '../workers/index.js';
import type { WorkerAdapter } from '../workers/adapter.js';
import { greyedClis, NEEDS_GIT, roomControls } from './room-controls.js';
import { BACK } from './room-done.js';
import type { RoomWay } from './room-login.js';
import { offerOf, type Rooms } from './rooms-api.js';
import { roomsOn } from './rooms-fixture.js';

const door = (id: string): WorkerAdapter => {
  const found = roomDoors().find((a) => a.capability.id === id);
  if (found === undefined) throw new Error(`no ${id} door`);
  return found;
};

describe('a CLI as the form offers it', () => {
  it('wears its maker’s name and the mark its models wear in the picker; another CLI its own name, plainly marked', () => {
    expect(offerOf(door('codex'))).toMatchObject({ id: 'codex', name: 'Codex', mark: '⬢' });
    // Its maker's spelling, as `Codex` beside it is (task row 107): `gemini` read as a typo in that list.
    expect(offerOf(door('gemini'))).toEqual({ id: 'gemini', name: 'Gemini', mark: '◇', models: [] });
  });
});

describe('a folder that is not a repo yet', () => {
  it('offers each installed CLI that could drive one, greyed with why — never one with no way to drive it', () => {
    const { room: gone, ...headless } = door('codex');
    leftOut(gone);
    const installed = roomDoors().slice(0, 2);
    const greyed = greyedClis([...installed, { ...headless, capability: { ...headless.capability, id: 'raw-openai' } }]);
    expect(greyed.map((o) => o.id)).toEqual(installed.map((a) => a.capability.id));
    expect(greyed.every((o) => o.unavailable === NEEDS_GIT && o.models.length === 0)).toBe(true);
    expect(NEEDS_GIT).toBe("needs git — Briefy's first task sets it up");
  });

  it('is what room.clis answers where no rooms can open; with nothing there, nothing', async () => {
    const greyed = greyedClis([door('codex')]);
    expect(await roomControls(null, 'this folder is not a git repo', () => greyed).roomClis?.()).toEqual(greyed);
    expect(await roomControls(null, 'workers are off', () => []).roomClis?.()).toEqual([]);
  });
});

describe('an agent the person opens', () => {
  it('is opened as theirs where they asked for it, also once its CLI is signed in from a card, and never on another caller’s call', async () => {
    const h = await roomsOn(BACK), opened: boolean[] = [], signedIn: unknown[] = [];
    let waits: RoomWay | null = null;
    const rooms: Rooms = {
      ...h.rooms, gate: () => Promise.resolve(ok(waits)),
      device: async (_cli, _way, then) => { signedIn.push(await then()); return ok('sign in on the card'); },
      open: (_cli, how) => { opened.push(how?.asPerson !== undefined); return Promise.resolve(ok('9')); },
    };
    const { room } = roomControls(rooms, 'no pool', () => []), asPerson = asPersonFor('here');
    await room('codex', undefined, asPerson);
    await room('codex', { hands: true }, asPerson);
    waits = { login: 'signs-in', signIn: { command: 'codex', args: ['login'] } };
    await room('codex', undefined, asPerson);
    await room('codex', undefined, asPersonFor('program'));
    waits = null;
    await room('codex', undefined, asPersonFor('program'));
    expect(opened).toEqual([true, true, true, false, false]);
    // What the opening came to goes back to the sign-in, which says it.
    expect(signedIn).toEqual([ok('9'), ok('9')]);
    await h.close();
  });
});
