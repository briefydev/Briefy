// Each step said on the film (the owner, 2026-10-06): the steps' words laid onto the frames they ran on, joined where a
// sped-up walk ran them too close to read apart, the end said where the walk stopped short — and drawn by this
// machine's own ffmpeg into a strip under the page, with the plain film where it cannot draw them.
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { captionOf, captionTrack, fontHere, stepShown, type Mark } from './pr-captions.js';
import { encode, hasDrawtext, hasFfmpeg, type Reel } from './pr-film.js';

const run = promisify(execFile);

describe('the words a step is said in', () => {
  it('says a batch without its waits, an address by its path, a kept secret by its key — and a batch of waits as nothing', () => {
    expect(captionOf([{ step: 'navigate', url: 'http://127.0.0.1:5173/orders?tab=2' }])).toBe('open /orders?tab=2');
    expect(captionOf([{ step: 'navigate', url: 'http://127.0.0.1:5173' }])).toBe('open /');
    expect(captionOf([{ step: 'click', role: 'tab', name: 'Pending' }, { step: 'wait', signal: 'idle' }, { step: 'expect', fact: 'text', value: 'Ada' }])).toBe('click "Pending" · expect text Ada');
    expect(captionOf([{ step: 'type', ref: 'e4', text: '', secret: 'password' }])).toBe('type e4 (filled a secret: the kept password)');
    expect(captionOf([{ step: 'wait', signal: 'quiet' }])).toBe('');
    expect(stepShown({ step: 'click', role: 'button', name: 'Save' })).toBe('click "Save"');
  });
});

describe('the caption track', () => {
  /** Pictures taken at these times, in milliseconds. */
  const stills = (ms: readonly number[]): readonly { readonly at: number }[] => ms.map((at) => ({ at }));
  const marks = (m: readonly (readonly [number, string])[]): readonly Mark[] => m.map(([at, said]) => ({ at, said }));
  /** Picture i on `counts[i]` frames, then the end held for `held`. */
  const laid = (counts: readonly number[], held: number): readonly number[] => [...counts.flatMap((n, i) => Array.from({ length: n }, () => i)), ...Array.from({ length: held }, () => counts.length - 1)];

  it('says each step from the frame the page stood at when it ran, until the next — the last to the end', () => {
    const frames = laid([10, 10, 1], 30);
    const track = captionTrack({ stills: stills([0, 1000, 2000]), marks: marks([[500, 'click "Pending"'], [1500, 'type "Search" "ada"']]), frames, held: 30, ending: '' });
    expect(track).toEqual([
      { from: 0, to: 9, text: 'click "Pending"', end: false },
      { from: 10, to: 50, text: 'type "Search" "ada"', end: false },
    ]);
  });

  it('a step before the first picture is said from the first frame; one said twice running is said once', () => {
    const frames = laid([10, 10], 30);
    const track = captionTrack({ stills: stills([1000, 2000]), marks: marks([[0, 'open /orders'], [2500, 'expect text Ada'], [3000, 'expect text Ada']]), frames, held: 30, ending: '' });
    expect(track.map((c) => [c.from, c.text])).toEqual([[0, 'open /orders'], [10, 'expect text Ada']]);
  });

  it('joins a step run too close behind the last to it, from the first — never a caption flashed past reading', () => {
    // A long walk sped up to fit: two clicks two frames apart on the film.
    const frames = laid([2, 20], 30);
    const track = captionTrack({ stills: stills([0, 100]), marks: marks([[0, 'click "A"'], [150, 'click "B"']]), frames, held: 30, ending: '' });
    expect(track).toEqual([{ from: 0, to: 51, text: 'click "A" · click "B"', end: false }]);
  });

  it('where the walk stopped short, says why over the held end in a caption of its own', () => {
    const frames = laid([10, 1], 30);
    const track = captionTrack({ stills: stills([0, 1000]), marks: marks([[0, 'click "Pending"']]), frames, held: 30, ending: 'the code before parts here: no element called "Pending"' });
    expect(track).toEqual([
      { from: 0, to: 10, text: 'click "Pending"', end: false },
      { from: 11, to: 40, text: 'the code before parts here: no element called "Pending"', end: true },
    ]);
  });

  it('cuts a caption too long for one line, keeping its head', () => {
    const long = `type "Notes" "${'x'.repeat(200)}"`;
    const [only] = captionTrack({ stills: stills([0]), marks: marks([[0, long]]), frames: laid([1], 30), held: 30, ending: '' });
    expect(only?.text).toHaveLength(96);
    expect(only?.text.startsWith('type "Notes" "xxx')).toBe(true);
    expect(only?.text.endsWith('…')).toBe(true);
  });

  it('finds a font to draw in on this machine, the first there is', () => {
    expect(fontHere(() => false)).toBeNull();
    expect(fontHere((f) => f.includes('DejaVu'))).toBe('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf');
  });
});

// The film made by this machine's ffmpeg, its frames read back: the strip under the page has words on it where the
// captions are drawn, the end's in amber, and a filter ffmpeg cannot run leaves the plain film, not none.
describe('the captioned film, by the ffmpeg here', async () => {
  const ffmpeg = await hasFfmpeg();
  // Homebrew's own ffmpeg has no `drawtext`: there a film is plain, which the last test proves, and none is captioned.
  const drawtext = ffmpeg && (await hasDrawtext());
  const WIDTH = 1280;
  const HEIGHT = 800;
  const STRIP = 48;
  const reel = (said: readonly Mark[]): Reel => ({ stills: [{ file: 'a.jpg', at: 0 }, { file: 'b.jpg', at: 1000 }], end: 'b', marks: said });

  /** A side's folder with its two pictures, as the recorder leaves it: one film is made of each. */
  const pictures = async (): Promise<string> => {
    const dir = mkdtempSync(join(tmpdir(), 'briefy-captions-'));
    for (const [file, colour] of [['a.jpg', '0x2e9cc2'], ['b.jpg', '0x3a7d44']] as const) await run('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=${colour}:s=${String(WIDTH)}x${String(HEIGHT)}`, '-frames:v', '1', join(dir, file)]);
    return dir;
  };

  /** The film's size, and frame `n`'s strip — the rows under the page — as RGB bytes. */
  const probe = async (file: string, n: number): Promise<{ readonly size: string; readonly strip: Buffer }> => {
    const size = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file]);
    const [, h = '0'] = size.stdout.trim().split(',');
    const top = Math.max(0, Number(h) - STRIP);
    const strip = await run('ffmpeg', ['-loglevel', 'error', '-i', file, '-vf', `select=eq(n\\,${String(n)}),crop=iw:${String(STRIP)}:0:${String(top)}`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer', maxBuffer: 16_777_216 });
    return { size: size.stdout.trim(), strip: strip.stdout };
  };
  /** Pixels in an RGB strip that pass `is`. */
  const count = (rgb: Buffer, is: (r: number, g: number, b: number) => boolean): number => {
    let n = 0;
    for (let i = 0; i + 2 < rgb.length; i += 3) if (is(rgb[i] ?? 0, rgb[i + 1] ?? 0, rgb[i + 2] ?? 0)) n += 1;
    return n;
  };
  const white = (r: number, g: number, b: number): boolean => r > 200 && g > 200 && b > 200;
  const amber = (r: number, g: number, b: number): boolean => r > 200 && g > 120 && g < 210 && b < 140;

  it.skipIf(!drawtext)('draws each step under the page, and why it stopped over the held end in amber', async () => {
    const dir = await pictures();
    const made = await encode(dir, reel([{ at: 0, said: 'click "Pending"' }]), join(dir, 'captioned'), { ffmpeg: true, ending: 'the code before parts here: no element called "Pending"' });
    expect(made).toEqual({ ok: true, value: join(dir, 'captioned.mp4') });
    const first = await probe(join(dir, 'captioned.mp4'), 0);
    expect(first.size).toBe(`${String(WIDTH)},${String(HEIGHT + STRIP)}`);
    expect(count(first.strip, white)).toBeGreaterThan(100);
    expect(count(first.strip, amber)).toBe(0);
    const held = await probe(join(dir, 'captioned.mp4'), 35);
    expect(count(held.strip, amber)).toBeGreaterThan(100);
  });

  it.skipIf(!drawtext)('a font file that is not there is drawn in fontconfig\'s own — still captioned', async () => {
    const dir = await pictures();
    expect((await encode(dir, reel([{ at: 0, said: 'click "Pending"' }]), join(dir, 'fontless'), { ffmpeg: true, font: '/nowhere/None.ttf' })).ok).toBe(true);
    const first = await probe(join(dir, 'fontless.mp4'), 0);
    expect([first.size, count(first.strip, white) > 100]).toEqual([`${String(WIDTH)},${String(HEIGHT + STRIP)}`, true]);
  });

  it.skipIf(!ffmpeg)('a caption filter this ffmpeg cannot run, or a caption with a secret, leaves the plain film — never none', async () => {
    // A filter ffmpeg refuses: as one built with no `drawtext` refuses any.
    const dir = await pictures();
    expect((await encode(dir, reel([{ at: 0, said: 'click "Pending"' }]), join(dir, 'refused'), { ffmpeg: true, font: "/nowhere/it's.ttf" })).ok).toBe(true);
    expect((await probe(join(dir, 'refused.mp4'), 0)).size).toBe(`${String(WIDTH)},${String(HEIGHT)}`);
    const other = await pictures();
    expect((await encode(other, reel([{ at: 0, said: 'type "Key" "$API_KEY"' }]), join(other, 'secret'), { ffmpeg: true })).ok).toBe(true);
    expect((await probe(join(other, 'secret.mp4'), 0)).size).toBe(`${String(WIDTH)},${String(HEIGHT)}`);
  });
});
