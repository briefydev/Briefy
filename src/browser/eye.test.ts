import { describe, expect, it } from 'vitest';
import { EYE } from '../core/budgets.js';
import { ok, type Result } from '../core/result.js';
import { openStore } from '../memory/store.js';
import { keptHere } from '../memory/store-repo.js';
import { createEye, cropFor, nameFrom, namedLines, printOf, type Seen } from './eye.js';
import type { Box, Ref } from './protocol.js';
import { workerDrive } from '../drive/worker.js';
import { goalToolReply } from '../workers/browser-tool.js';

const VIEW = { w: 1456, h: 819 };
const TOKEN_PX = 28;
const MAX_IMAGE_TOKENS = 400;

const refOf = (o: Partial<Ref> & { readonly ref: string }): Ref => ({ role: 'button', name: '', box: { x: 100, y: 100, w: 24, h: 24 }, ...o });

it('returns its crop to the driving worker, applies that worker’s name and reuses it without another look', async () => {
  const worker = workerDrive();
  let captures = 0;
  const eye = createEye({ crops: () => { captures += 1; return Promise.resolve(['Y3JvcA==']); }, zoom: worker.zoom, store: null, log: () => undefined });
  const refs = [refOf({ ref: 'e4' })];
  const reply = goalToolReply(await worker.run(async () => {
    eye.seen('https://app.example', refs, VIEW);
    return (await eye.ready('https://app.example', refs)).map((r) => r.name).join('\n');
  }));
  expect(reply.content.find((p) => p.type === 'image')).toEqual({ type: 'image', data: 'Y3JvcA==', mimeType: 'image/jpeg' });
  const instruction = reply.content.flatMap((p) => p.type === 'text' ? [p.text] : []).join('\n');
  expect(instruction).toContain('Name that control');
  const id = /decision "([^"]+)"/u.exec(instruction)?.[1] ?? '';
  expect((await worker.answer(id, 'settings')).content).toEqual([{ type: 'text', text: 'settings' }]);
  expect(eye.seen('https://app.example', refs, VIEW).map((r) => r.name)).toEqual(['settings']);
  expect(captures).toBe(1);
});

/** An eye on a script: every crop asked for is answered, every look is counted. */
const eyeOn = (o: { readonly says: string; readonly store?: ReturnType<typeof openStore> }) => {
  const shots: (readonly Box[])[] = [];
  const looked: string[] = [];
  const store = o.store?.ok === true ? o.store.value : null;
  const eye = createEye({
    crops: (clips) => {
      shots.push(clips);
      return Promise.resolve(clips.map((_c, i) => `crop${String(i)}`));
    },
    zoom: (_prompt, image): Promise<Result<string, string>> => {
      looked.push(image.data);
      return Promise.resolve(ok(o.says));
    },
    store,
    log: () => undefined,
  });
  return { eye, shots, looked };
};

it('names an element for a goal of the user’s own work by a look of its own, and for any other by the name kept', async () => {
  const opened = openStore(':memory:'), store = opened.ok ? opened.value : expect.unreachable('no store'), refs = [refOf({ ref: 'e4' })], origin = 'https://app.example';
  store.keepLook({ origin, print: printOf(refOf({ ref: 'e4' })), name: 'theirs', x: 500, y: 500, source: 'cloud' }, 1);
  const named = async (from: ReturnType<typeof keptHere>): Promise<readonly unknown[]> => {
    const { eye, looked } = eyeOn({ says: 'settings', store: ok(from) });
    const before = eye.seen(origin, refs, VIEW).map((r) => r.name);
    return [before, (await eye.ready(origin, refs)).map((r) => r.name), looked.length];
  };
  expect(await named(store)).toEqual([['theirs'], ['theirs'], 0]);
  expect(await named(keptHere(store, '/r'))).toEqual([[''], ['settings'], 1]);
});

describe('the crop a look is cut', () => {
  it('grows the box so what is beside it is in the picture, and never leaves the viewport', () => {
    const crop = cropFor({ x: 0, y: 0, w: 24, h: 24 }, VIEW);
    expect(crop.w).toBe(24 * EYE.growth);
    expect(crop.x).toBe(0);
    expect(crop.y).toBe(0);
  });

  it('stays under the 400 image tokens the spec caps one look at', () => {
    const crop = cropFor({ x: 700, y: 400, w: 600, h: 600 }, VIEW);
    expect(Math.ceil(crop.w / TOKEN_PX) * Math.ceil(crop.h / TOKEN_PX)).toBeLessThanOrEqual(MAX_IMAGE_TOKENS);
  });

  it('keeps a box at the far edge inside the picture', () => {
    const crop = cropFor({ x: 1440, y: 800, w: 16, h: 16 }, VIEW);
    expect(crop.x + crop.w).toBeLessThanOrEqual(VIEW.w);
    expect(crop.y + crop.h).toBeLessThanOrEqual(VIEW.h);
  });
});

describe('what a model answered, as a name', () => {
  it('takes the first line, without its quotes or its full stop', () => {
    expect(nameFrom('"Settings."\nthat is the gear')).toBe('settings');
  });

  it('is nothing when the model could not tell, so the element is looked at again another day', () => {
    expect(nameFrom('unknown')).toBe('');
    expect(nameFrom('')).toBe('');
  });

  it('is never longer than a name', () => {
    expect(nameFrom('a'.repeat(200)).length).toBe(EYE.nameChars);
  });
});

describe('the eye', () => {
  it('looks only at what the page left nameless, and at most six of them', () => {
    const { eye, shots } = eyeOn({ says: 'settings' });
    const refs = [refOf({ ref: 'e1', name: 'Save', path: 'a' }), ...Array.from({ length: 9 }, (_v, i) => refOf({ ref: `x${String(i)}`, path: `p${String(i)}` }))];
    eye.seen('https://x', refs, VIEW);
    expect(shots[0]?.length).toBe(EYE.refs);
  });

  it('looks at a control, never at what only holds or announces — LinkedIn\'s nameless wrappers (2026-09-24)', () => {
    const { eye, shots } = eyeOn({ says: 'unknown' });
    const holders = ['presentation', 'status', 'region', 'iframe', 'alert', 'listitem'].map((role, i) => refOf({ ref: `h${String(i)}`, role, path: `h${String(i)}` }));
    eye.seen('https://x', [...holders, refOf({ ref: 'e9', role: 'div', path: 'play' }), refOf({ ref: 'e10', role: 'link', path: 'photo' })], VIEW);
    expect(shots[0]?.length).toBe(2);
  });

  it('is early: the screen comes back at once, and the names come back when the look has landed', async () => {
    const { eye } = eyeOn({ says: 'settings' });
    const refs = [refOf({ ref: 'e1', path: 'a' })];
    expect(eye.seen('https://x', refs, VIEW)[0]?.name).toBe('');
    const ready = await eye.ready('https://x', refs);
    expect(ready[0]?.name).toBe('settings');
    expect(ready[0]?.nameFrom).toBe('eye');
  });

  it('is once in a process: the same element on a second screen is not looked at again', async () => {
    const { eye, looked } = eyeOn({ says: 'settings' });
    const refs = [refOf({ ref: 'e1', path: 'a' })];
    eye.seen('https://x', refs, VIEW);
    await eye.ready('https://x', refs);
    eye.seen('https://x', [refOf({ ref: 'e9', path: 'a' })], VIEW);
    await eye.ready('https://x', refs);
    expect(looked.length).toBe(1);
    expect(eye.looks()).toBe(1);
  });

  it('is once across daemons: a name kept in the store comes back with no look at all', async () => {
    const store = openStore(':memory:');
    const first = eyeOn({ says: 'settings', store });
    const refs = [refOf({ ref: 'e1', path: 'a' })];
    first.eye.seen('https://x', refs, VIEW);
    await first.eye.ready('https://x', refs);

    const second = eyeOn({ says: 'other', store });
    const seen = second.eye.seen('https://x', refs, VIEW);
    expect(seen[0]?.name).toBe('settings');
    expect(second.looked.length).toBe(0);
    expect(second.eye.looks()).toBe(0);
  });

  it('keeps a look under where the element stands, what it is, and what it looks like', () => {
    expect(printOf(refOf({ ref: 'e1', path: 'main>button', role: 'button', look: { colour: 'grey', kind: 'icon', place: 'header', near: '' } }))).toBe('main>button|button|icon');
  });
});

describe('the lines the planner reads', () => {
  it('says the name the eye gave where the page had none', () => {
    const named: Ref = { ...refOf({ ref: 'e1' }), name: 'settings', nameFrom: 'eye' };
    expect(namedLines(['button "" [e1]', 'button "Save" [e2]'], [named])).toEqual(['button "settings" (eye name) [e1]', 'button "Save" [e2]']);
  });

  it('leaves every line alone when the eye named nothing', () => {
    const lines = ['button "" [e1]'];
    expect(namedLines(lines, [refOf({ ref: 'e1' })])).toEqual(lines);
  });
});

/** The shape the store keeps, as the eye writes it: named here so a change to it fails this file too. */
const KEPT: Seen = { name: 'settings', x: 500, y: 500, source: 'kept' };
describe('what a look is', () => {
  it('is a name, a point in the crop, and which eye answered', () => {
    expect(Object.keys(KEPT).sort()).toEqual(['name', 'source', 'x', 'y']);
  });
});
