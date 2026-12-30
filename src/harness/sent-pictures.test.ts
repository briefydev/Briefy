import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { underHome } from '../core/repo.js';
import { pictured } from './front-images.js';
import { SENT_PICTURE_CHARS, withSentPictures } from './sent-pictures.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64');
const home = (): string => mkdtempSync(join(tmpdir(), 'sent-pictures-'));

it('leaves a line with no pictures as it was', async () => {
  expect(await withSentPictures(home(), 'fix the header', undefined)).toEqual({ ok: true, value: 'fix the header' });
});

it('keeps each sent picture under drops and mentions it the way a dropped one is read', async () => {
  const at = home();
  const line = await withSentPictures(at, 'match this screen', [{ mediaType: 'image/jpeg', data: JPEG }, { mediaType: 'image/png', data: PNG }], { now: 7 });
  if (!line.ok) throw new Error(line.error);
  // Spelled from home where it is under home, as a drop's own mention is (`ui/drop.ts`): a home's path names its owner.
  expect(line.value).toBe(`match this screen @${underHome(join(at, 'drops', '7-sent-1.jpg'), homedir())} @${underHome(join(at, 'drops', '7-sent-2.png'), homedir())}`);
  expect(readFileSync(join(at, 'drops', '7-sent-1.jpg')).toString('base64')).toBe(JPEG);
  // The one existing road from here: the front's own reading of a mention sends the picture with the turn.
  const seen = await pictured(line.value, at);
  expect(seen.images).toEqual([{ mediaType: 'image/jpeg', data: JPEG }, { mediaType: 'image/png', data: PNG }]);
  expect(seen.text).toBe('match this screen [image: 7-sent-1.jpg] [image: 7-sent-2.png]');
});

it.each([
  ['more than four', Array.from({ length: 5 }, () => ({ mediaType: 'image/jpeg' as const, data: JPEG })), 'at most 4 pictures'],
  ['too large together', [{ mediaType: 'image/jpeg' as const, data: 'A'.repeat(SENT_PICTURE_CHARS + 1) }], 'too large'],
  ['bytes that are no picture', [{ mediaType: 'image/jpeg' as const, data: JPEG }, { mediaType: 'image/png' as const, data: Buffer.from('#!/bin/sh').toString('base64') }], 'not a JPEG or PNG'],
])('refuses %s and keeps nothing', async (_name, images, why) => {
  const at = home();
  const line = await withSentPictures(at, 'look', images);
  expect(line.ok ? '' : line.error).toContain(why);
  expect(() => readdirSync(join(at, 'drops'))).toThrow();
});
