// The clipboard's picture, by what a machine has. Every reader here is the test's own: this machine's clipboard is the
// developer's, and no test reads it.
import { describe, expect, it } from 'vitest';
import { pngOf } from '../evals/png-fixture.js';
import { clippedPicture, type RunClip } from './clipboard.js';

const png = pngOf(6, 4, () => [0, 128, 255]);
const failing = (more: object): RunClip => () => Promise.reject(Object.assign(new Error('failed'), more));
const missing = { code: 'ENOENT' };

describe('the picture on the clipboard', () => {
  it('is read on macOS from the hex AppleScript writes, asked for as a picture and nothing else', async () => {
    const asked: (readonly string[])[] = [];
    const run: RunClip = (argv) => { asked.push(argv); return Promise.resolve(Buffer.from(`«data PNGf${png.toString('hex').toUpperCase()}»\n`)); };
    expect(await clippedPicture({ platform: 'darwin', run })).toEqual({ kind: 'picture', png });
    expect(asked).toEqual([['/usr/bin/osascript', '-e', 'the clipboard as «class PNGf»']]);
  });

  it('is read on Linux with the first of the two programs that is there', async () => {
    const asked: string[] = [];
    const run: RunClip = (argv) => { asked.push(argv[0]); return argv[0] === 'xclip' ? Promise.resolve(png) : failing(missing)(argv); };
    expect(await clippedPicture({ platform: 'linux', run })).toEqual({ kind: 'picture', png });
    expect(asked).toEqual(['wl-paste', 'xclip']);
  });

  it.each([
    ['holds none', 'darwin', failing({ code: 1 }), /^no picture on the clipboard$/u],
    ['gives back words', 'linux', () => Promise.resolve(Buffer.from('hunter2')), /^no picture on the clipboard$/u],
    ['is too slow', 'darwin', failing({ killed: true }), /in time/u],
    ['holds too much', 'darwin', failing({ code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }), /too large/u],
    ['has no program to read it', 'linux', failing(missing), /save it to a file/u],
    ['is of a machine it does not know', 'win32', failing({}), /save it to a file/u],
  ] as const)('says why where it %s', async (_, platform, run, why) => {
    const got = await clippedPicture({ platform, run });
    expect(got.kind === 'none' ? got.why : '').toMatch(why);
  });
});
