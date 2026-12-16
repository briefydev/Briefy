// E150's cases (2026-09-24, the owner: "it should be able to do anything… lets not limit things"): the browser's
// own hands on the real extension in a throwaway Chrome, each on a fresh tab of the fixture and each read back from
// what the page itself heard — a CV into a picker whose input is hidden, files dropped, an image and text pasted,
// a stroke drawn on a canvas with a held pointer, a card carried by the page's own HTML drag, a right-click, a
// double-click, the wheel, real keys, and code in the page answering. Every event the page hears says it was a
// person's (`isTrusted`).
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Fixture } from '../../app-fixture.js';
import { ranError, tabRead, untilMs, type Eyes } from '../../browser-stand.js';
import type { Chrome } from '../../browser-fixture.js';
import { held, type Checks } from '../../kit.js';
import type { RunStep } from '../../../drive/plan.js';
import { sleep } from '../../../core/time.js';
import { INVOICE } from './pages.js';

type Case = Checks & { readonly ok: boolean };
/** A stroke a hand drew across the pad is many moves, not a jump: at least this many. */
const STROKE_MOVES = 10;
const TWICE = 2;
/** How long a small file is given to land in Downloads, and how often it is looked for. */
const DOWNLOAD_MS = 5000;
const POLL_MS = 100;
const landed = async (path: string): Promise<void> => {
  const end = Date.now() + DOWNLOAD_MS;
  while (Date.now() < end && (await stat(path).catch(() => null)) === null) await sleep(POLL_MS);
};

/** The ref the tree lists an element under by its name. */
const refOf = (lines: string, name: string): string => lines.split('\n').find((l) => l.includes(`"${name}"`))?.match(/\[([\w.]+)\]/u)?.[1] ?? 'e0';

/** A case whose tab never opened: one check, failed, saying why. */
const notOpened = (why: string): Case => held([[`the tab opened: ${why}`, false]]);

/** A fresh tab of the fixture, the steps made with the refs its tree gave, and the lines the page heard after. */
const handsOn = async (s: Eyes, f: Fixture, steps: (ref: (name: string) => string) => readonly RunStep[]): Promise<{ readonly error: string; readonly heard: string; readonly facts: readonly string[] }> => {
  const read = await tabRead(s, `${f.origin}/hands`);
  if (!read.ok) return { error: read.error, heard: '', facts: [] };
  const { tab, lines } = read.value;
  const ran = await tab.run(steps((name) => refOf(lines, name)));
  const after = await tab.look();
  const facts = tab.facts();
  tab.close();
  return { error: ranError(ran), heard: after.ok ? after.value.text : '', facts };
};

const files = async (): Promise<{ readonly cv: string; readonly png: string }> => {
  const dir = await mkdtemp(join(tmpdir(), 'briefy-e150-'));
  const cv = join(dir, 'cv.txt');
  const png = join(dir, 'shot.png');
  await writeFile(cv, 'Ada');
  await writeFile(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  return { cv, png };
};

/** Files in: a CV into the picker behind a styled label (its input 0×0), a file dropped, text and an image pasted. */
const filesIn = async (s: Eyes, f: Fixture): Promise<Case> => {
  const { cv, png } = await files();
  const r = await handsOn(s, f, (ref) => [
    { step: 'upload', ref: ref('Upload CV'), files: [cv] },
    { step: 'drop', ref: ref('Drop zone'), files: [png] },
    { step: 'paste', ref: ref('Paste box'), text: 'hello from Briefy' },
    { step: 'paste', ref: ref('Paste box'), files: [png] },
  ]);
  return held([
    [`the program ran: ${r.error || 'yes'}`, r.error === ''],
    [`the picker took the CV: ${r.heard}`, r.heard.includes('upload: cv.txt 3 bytes')],
    [`…and said so to the validator: ${r.facts.join(' / ')}`, r.facts.includes('the file picker took cv.txt')],
    ['the file was dropped on the zone', r.heard.includes('drop: shot.png')],
    ['the text was pasted', r.heard.includes('paste text: hello from Briefy')],
    ['the image was pasted as a file', r.heard.includes('paste file: shot.png image/png')],
  ]);
};

/** The pointer: a stroke drawn with the button held, a card carried by HTML drag, a right-click, a double-click, the wheel. */
const pointer = async (s: Eyes, f: Fixture): Promise<Case> => {
  const r = await handsOn(s, f, (ref) => [
    { step: 'pointer', path: [{ ref: ref('Signature pad'), dx: 0.1, dy: 0.2 }, { ref: ref('Signature pad'), dx: 0.9, dy: 0.5 }, { ref: ref('Signature pad'), dx: 0.4, dy: 0.8 }] },
    { step: 'drag', ref: ref('Card A'), to: { ref: ref('Done column') } },
    { step: 'pointer', path: [{ ref: ref('Right-click me') }], button: 'right' },
    { step: 'pointer', path: [{ ref: ref('Double-click me') }], count: 2 },
    { step: 'wheel', ref: ref('Map'), deltaY: 300 },
  ]);
  const stroke = /stroke: (\d+) moves (\w+)/u.exec(r.heard);
  return held([
    [`the program ran: ${r.error || 'yes'}`, r.error === ''],
    [`a stroke was drawn with the button held, by a person's pointer: ${stroke?.[0] ?? r.heard}`, Number(stroke?.[1] ?? 0) >= STROKE_MOVES && stroke?.[2] === 'trusted'],
    ['the card was carried to the column by the page\'s own drag', r.heard.includes('moved: Card A')],
    ['a real right-click opened the context menu', r.heard.includes('context trusted')],
    ['a real double-click', r.heard.includes('dbl trusted')],
    ['the wheel over the map', r.heard.includes('wheel: 300')],
  ]);
};

/** Real keys, and code in the page answering. */
const keysAndCode = async (s: Eyes, f: Fixture): Promise<Case> => {
  const r = await handsOn(s, f, (ref) => [
    { step: 'pointer', path: [{ ref: ref('Paste box') }] },
    { step: 'keys', text: 'mod+k' },
    { step: 'keys', text: 'x', times: 2 },
    { step: 'code', js: 'return { title: document.title, lines: document.querySelectorAll("#log p").length }' },
  ]);
  return held([
    [`the program ran: ${r.error || 'yes'}`, r.error === ''],
    [`a chord, as a keyboard sends it: ${r.heard}`, r.heard.includes('key: mod+k trusted')],
    ['a key pressed twice', (r.heard.match(/key: x trusted/gu) ?? []).length === TWICE],
    [`the code's answer read back: ${r.facts.join(' / ')}`, r.facts.some((l) => l.startsWith('the code returned: {') && l.includes('"title":"Hands — fixture"'))],
  ]);
};

/** The whole browser: a link to a new tab followed there, a sign-in popup followed and back once it closed itself,
 *  and a file the page saved, said with where it went. */
const tabsAndFiles = async (s: Eyes, f: Fixture): Promise<Case> => {
  const read = await tabRead(s, `${f.origin}/hands`);
  if (!read.ok) return notOpened(read.error);
  const { tab, lines } = read.value;
  const ref = (name: string): string => refOf(lines, name);
  const docs = await tab.run([{ step: 'click', ref: ref('Open docs') }]);
  const onDocs = await tab.look();
  const saved = join(homedir(), 'Downloads', INVOICE);
  await rm(saved, { force: true });
  const again = await tabRead(s, `${f.origin}/hands`);
  if (!again.ok) return notOpened(again.error);
  const t2 = again.value.tab;
  const ref2 = (name: string): string => refOf(again.value.lines, name);
  await t2.run([{ step: 'pointer', path: [{ ref: ref2('Sign in') }] }]);
  const onPopup = await t2.look();
  await t2.run([{ step: 'click', name: 'Allow', role: 'button' }, { step: 'wait', signal: 'quiet' }]);
  const afterPopup = await t2.look();
  await t2.run([{ step: 'click', ref: ref2('Download invoice') }, { step: 'wait', signal: 'quiet' }]);
  await landed(saved);
  // The file is on disk before the browser says the download completed, and the extension's `done` fact rides a
  // search after that: Edge lands it later than Chrome (CI, macOS). Read once both are in, or the wait is spent.
  const doneSaid = (): boolean => [...tab.facts(), ...t2.facts()].some((l) => l.startsWith('download done: '));
  await untilMs(doneSaid, DOWNLOAD_MS);
  const facts = [...tab.facts(), ...t2.facts()];
  tab.close();
  t2.close();
  const file = await readFile(saved, 'utf8').catch(() => '');
  await rm(saved, { force: true });
  return held([
    [`the link ran: ${ranError(docs) || 'yes'}`, ranError(docs) === ''],
    [`…and the hands followed to the new tab: ${onDocs.ok ? `${onDocs.value.where} ${onDocs.value.text}` : onDocs.error}`, onDocs.ok && onDocs.value.text.includes('Docs page')],
    [`a sign-in popup, followed: ${onPopup.ok ? onPopup.value.text : onPopup.error}`, onPopup.ok && onPopup.value.text.includes('Allow access?')],
    [`…and back on the page once it closed itself: ${afterPopup.ok ? afterPopup.value.text.replaceAll('\n', ' / ') : afterPopup.error}`, afterPopup.ok && afterPopup.value.text.includes('signed in')],
    [`the file the page saved is in Downloads: ${file}`, file === 'invoice 42: paid'],
    [`…and said with where it went: ${facts.filter((l) => l.startsWith('download')).join(' / ')}`, facts.some((l) => l.startsWith('download done: ') && l.includes(INVOICE))],
  ]);
};

/** A field whose click opens a dialog with a search box of its own: the text goes where a person's keys go. */
const dialogField = async (s: Eyes, f: Fixture): Promise<Case> => {
  const read = await tabRead(s, `${f.origin}/where`);
  if (!read.ok) return notOpened(read.error);
  const to = refOf(read.value.lines, 'Where to?');
  const { tab } = read.value;
  const ran = await tab.run([{ step: 'click', ref: to }, { step: 'type', ref: to, text: 'London' }, { step: 'click', ref: to }]);
  const after = await tab.look();
  tab.close();
  const heard = after.ok ? after.value.text : '';
  return held([
    [`click, type, click again on the field ran: ${ranError(ran) || 'yes'}`, ranError(ran) === ''],
    [`the text went into the dialog's own search box: ${heard.replaceAll('\n', ' / ')}`, heard.includes('searching: London')],
  ]);
};

export const e150Cases = (s: Eyes, _chrome: Chrome, f: Fixture): readonly (readonly [string, () => Promise<Case>])[] => [
  ['e150-files-in', () => filesIn(s, f)],
  ['e150-pointer', () => pointer(s, f)],
  ['e150-keys-code', () => keysAndCode(s, f)],
  ['e150-tabs-files', () => tabsAndFiles(s, f)],
  ['e150-dialog-field', () => dialogField(s, f)],
];
