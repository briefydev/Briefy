import { describe, expect, it } from 'vitest';
import { declaresMeasures, factsOf, measurable, measuresFit, missesOf, sheetOf, type Probe } from './kept-facts.js';

/** What `ffprobe` prints of a 1920×1080 film: three seconds long unless its length is written otherwise, with a sound
 *  track or without one. */
const film = (o: { readonly sound: boolean; readonly duration?: string | null }): string => JSON.stringify({
  format: o.duration === null ? {} : { duration: o.duration ?? '3.000000' },
  streams: [{ codec_type: 'video', width: 1920, height: 1080 }, ...(o.sound ? [{ codec_type: 'audio' }] : [])],
});
const answering = (ran: { readonly ok: boolean; readonly out: string; readonly said?: string }): Probe => () => Promise.resolve({ said: '', ...ran });
const FACTS = { seconds: 3, width: 1920, height: 1080, sound: false };
const SPAN: [number, number] = [2.5, 3.5];
const STORED = '/store/ab/abcd/final.mp4';

describe('Briefy measures a kept film itself', () => {
  it('reads its length, its picture and its sound from ffprobe, asked for the copy in that copy’s own room', async () => {
    const asked: unknown[] = [];
    const probe: Probe = (program, args, at) => { asked.push([program, ...args, at]); return Promise.resolve({ ok: true, out: film({ sound: true }), said: '' }); };
    expect(await factsOf(probe, STORED)).toEqual({ ok: true, value: { ...FACTS, sound: true } });
    expect(asked).toEqual([['ffprobe', '-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '--', STORED, { dir: '/store/ab/abcd', film: STORED }]]);
    // A warning beside a good answer is not part of the answer.
    expect(await factsOf(answering({ ok: true, out: film({ sound: false }), said: '[mov] a warning\n' }), STORED)).toEqual({ ok: true, value: FACTS });
  });

  it('takes a length from the longest track where the file states none, and says none where nothing does', async () => {
    const tracks = JSON.stringify({ format: { duration: 'N/A' }, streams: [{ codec_type: 'video', width: 1920, height: 1080, duration: '2.5' }, { codec_type: 'audio', duration: '2.75' }] });
    expect(await factsOf(answering({ ok: true, out: tracks }), STORED)).toEqual({ ok: true, value: { ...FACTS, seconds: 2.75, sound: true } });
    expect(await factsOf(answering({ ok: true, out: film({ sound: false, duration: null }) }), STORED)).toEqual({ ok: true, value: { ...FACTS, seconds: null } });
  });

  it.each([
    [{ ok: false, out: '', said: 'sh: line 0: exec: ffprobe: not found' }, 'could not be measured: ffprobe is not installed'],
    [{ ok: false, out: '', said: '\n/store/final.mp4: Invalid data found when processing input\n' }, 'does not read as a video: /store/final.mp4: Invalid data found when processing input'],
    [{ ok: true, out: 'not json' }, 'could not be measured: ffprobe did not answer as it is asked to'],
    [{ ok: true, out: JSON.stringify({ format: { duration: '3.0' }, streams: [{ codec_type: 'audio' }] }) }, 'holds no picture'],
  ])('says why a file has no measures (%j)', async (ran, why) => {
    expect(await factsOf(answering(ran), STORED)).toEqual({ ok: false, error: why });
  });

  it('says each measure that leaves the declaration in the file’s own numbers, and nothing where all are met', () => {
    expect(missesOf(FACTS, { file: 'a.mp4', seconds: SPAN, width: 1920, height: 1080, sound: false })).toEqual([]);
    expect(missesOf(FACTS, { file: 'a.mp4' })).toEqual([]);
    expect(missesOf({ seconds: 10, width: 1280, height: 720, sound: true }, { file: 'a.mp4', seconds: SPAN, width: 1920, height: 1080, sound: false })).toEqual([
      'is 10.0 s, where it is declared 2.5 to 3.5 s',
      'is 1280 wide, where it is declared 1920',
      'is 720 high, where it is declared 1080',
      'has sound, where it is declared to have no sound',
    ]);
    // A film with no length written meets no declared length, and any other declaration as before.
    expect(missesOf({ ...FACTS, seconds: null }, { file: 'a.mp4', seconds: SPAN, width: 1920 })).toEqual(['has no length written in it, where it is declared 2.5 to 3.5 s']);
    expect(missesOf({ ...FACTS, seconds: null }, { file: 'a.mp4', width: 1920 })).toEqual([]);
  });

  it('asks ffmpeg for nine frames spread over the film’s length, three to a row, beside the stored copy', async () => {
    const asked: unknown[] = [];
    const probe: Probe = (program, args, at) => { asked.push([program, ...args, at]); return Promise.resolve({ ok: true, out: '', said: '' }); };
    expect(await sheetOf(probe, STORED, FACTS)).toBe('/store/ab/abcd/sheet.png');
    expect(asked).toEqual([['ffmpeg', '-v', 'error', '-y', '-reinit_filter', '0', '-i', STORED, '-vf', 'fps=9/3,scale=480:-2,tile=3x3', '-frames:v', '1', '/store/ab/abcd/sheet.png', { dir: '/store/ab/abcd', film: STORED }]]);
    // A film with no length written gives a frame a second; a maker that failed gives no sheet.
    await sheetOf(probe, STORED, { ...FACTS, seconds: null });
    expect(asked.at(-1)).toContain('fps=1,scale=480:-2,tile=3x3');
    expect(await sheetOf(answering({ ok: false, out: '' }), STORED, FACTS)).toBeNull();
  });

  it('knows the kinds it measures, a declaration that asks for a measure, and a measure a kind does not have', () => {
    expect(['out/final.mp4', 'a.MOV', 'b.webm', 'model.xlsx', 'deck.pptx', 'deck.PDF', 'notes.txt', 'old.xls'].map(measurable)).toEqual([true, true, true, true, true, true, false, false]);
    expect([{ file: 'a.mp4' }, { file: 'a.mp4', sound: false }, { file: 'a.mp4', seconds: SPAN }, { file: 'a.xlsx', errors: 0 }].map(declaresMeasures)).toEqual([false, true, true, true]);
    expect([{ file: 'a.mp4', seconds: SPAN }, { file: 'a.pptx', seconds: SPAN }, { file: 'a.mp4', slides: 3 }, { file: 'a.xlsx', sheets: 2, errors: 0 }, { file: 'a.pdf', pages: SPAN }, { file: 'a.txt' }].map(measuresFit)).toEqual([true, false, false, true, true, true]);
  });
});

describe('Briefy measures a kept workbook, deck and PDF itself', () => {
  const ROOM = { dir: '/store/ab/abcd', film: '/store/ab/abcd/model.xlsx' };
  const BOOK = { sheets: 2, formulas: 14, errors: 0, unworked: 0 };

  it('counts a workbook’s sheets, formulas, errors and unworked formulas in the jail, by the system’s own tools', async () => {
    const asked: (readonly [string, readonly string[], unknown])[] = [];
    const probe: Probe = (program, args, at) => { asked.push([program, args, at]); return Promise.resolve({ ok: true, out: '       2        2       14        1        3\n', said: '' }); };
    expect(await factsOf(probe, ROOM.film)).toEqual({ ok: true, value: { sheets: 2, formulas: 14, errors: 1, unworked: 3 } });
    const [[program, args, at] = ['', [], null]] = asked;
    expect([program, args[0], args.slice(2), at]).toEqual(['sh', '-c', ['sh', ROOM.film], ROOM]);
    expect(args[1]).toContain('PATH=/usr/bin:/bin; export PATH');
  });

  it.each([
    [{ ok: false, out: '', said: 'unzip: not found' }, 'could not be measured: unzip is not installed'],
    [{ ok: false, out: '', said: `[${ROOM.film}]\n  End-of-central-directory signature not found.` }, 'does not read as a workbook: unzip could not open it'],
    [{ ok: true, out: '0 0 0 0 0' }, 'does not read as a workbook: it holds no sheet'],
    [{ ok: true, out: '2 1 14 0 0' }, 'could not be measured: its sheets are written in a way Briefy does not read'],
    [{ ok: true, out: '2 2 x 0' }, 'could not be measured: its cells could not be counted'],
  ])('says why a workbook has no measures (%j)', async (ran, why) => {
    expect(await factsOf(answering(ran), ROOM.film)).toEqual({ ok: false, error: why });
  });

  it('counts a deck’s slides off what the file holds, and a PDF’s pages as pdfinfo says them', async () => {
    const names = ['[Content_Types].xml', 'ppt/slides/slide1.xml', 'ppt/slides/slide2.xml', 'ppt/slides/_rels/slide1.xml.rels', 'ppt/slideLayouts/slideLayout1.xml', 'ppt/slides/slide10.xml'].join('\n');
    expect(await factsOf(answering({ ok: true, out: names }), '/store/deck.pptx')).toEqual({ ok: true, value: { slides: 3 } });
    expect(await factsOf(answering({ ok: true, out: 'ppt/presentation.xml' }), '/store/deck.pptx')).toEqual({ ok: false, error: 'does not read as a deck: it holds no slide' });
    expect(await factsOf(answering({ ok: true, out: 'Title:          Deck\nPages:          12\nPage size:      960 x 540 pts\n' }), '/store/deck.pdf')).toEqual({ ok: true, value: { pages: 12 } });
    // The copy is said by its name alone: its path is under Briefy's home.
    expect(await factsOf(answering({ ok: false, out: '', said: 'I/O Error: Couldn’t open file ’/store/deck.pdf’' }), '/store/deck.pdf')).toEqual({ ok: false, error: 'does not read as a PDF: I/O Error: Couldn’t open file ’deck.pdf’' });
    expect(await factsOf(answering({ ok: false, out: '', said: 'sh: pdfinfo: command not found' }), '/store/deck.pdf')).toEqual({ ok: false, error: 'could not be measured: pdfinfo is not installed' });
  });

  it('says each count that leaves the declaration, a number or a span, in the file’s own numbers', () => {
    expect(missesOf(BOOK, { file: 'a.xlsx', sheets: 2, formulas: [10, 20], errors: 0 })).toEqual([]);
    expect(missesOf({ ...BOOK, errors: 3 }, { file: 'a.xlsx', sheets: 3, formulas: [20, 40], errors: 0 })).toEqual(['has 2 sheets, where it is declared 3', 'has 14 formulas, where it is declared 20 to 40', 'has 3 errors, where it is declared 0']);
    expect(missesOf({ slides: 14 }, { file: 'a.pptx', slides: [8, 12] })).toEqual(['has 14 slides, where it is declared 8 to 12']);
    expect(missesOf({ pages: 1 }, { file: 'a.pdf', pages: 2 })).toEqual(['has 1 page, where it is declared 2']);
    expect([missesOf({ slides: 9 }, { file: 'a.pptx', slides: [8, 12] }), missesOf({ pages: 2 }, { file: 'a.pdf' })]).toEqual([[], []]);
  });

  it('does not take a workbook’s errors as counted while a formula is stored with no worked-out value', () => {
    const unworked = { ...BOOK, unworked: 4 };
    expect(missesOf(unworked, { file: 'a.xlsx', errors: 0 })).toEqual(['has 4 formulas with no worked-out value, so its errors cannot be counted']);
    expect(missesOf(unworked, { file: 'a.xlsx', sheets: 2 })).toEqual([]);
  });

  it('draws a sheet of a PDF’s first pages, near square, and none of a workbook or a deck', async () => {
    const asked: (readonly string[])[] = [];
    const probe: Probe = (program, args) => { asked.push([program, ...args]); return Promise.resolve({ ok: true, out: '', said: '' }); };
    expect(await sheetOf(probe, '/store/ab/abcd/deck.pdf', { pages: 12 })).toBe('/store/ab/abcd/sheet.png');
    expect(asked).toEqual([
      ['pdftoppm', '-png', '-scale-to', '480', '-l', '12', '/store/ab/abcd/deck.pdf', '/store/ab/abcd/page'],
      ['ffmpeg', '-v', 'error', '-y', '-start_number', '1', '-i', '/store/ab/abcd/page-%02d.png', '-vf', 'tile=4x3:color=gray', '-frames:v', '1', '/store/ab/abcd/sheet.png'],
    ]);
    // A long document's sheet stops at twenty-five pages; one with no drawing tool has none.
    await sheetOf(probe, '/store/ab/abcd/deck.pdf', { pages: 140 });
    const [drawn = [], laid = []] = asked.slice(2);
    expect([drawn[5], laid[7], laid[9]]).toEqual(['25', '/store/ab/abcd/page-%03d.png', 'tile=5x5:color=gray']);
    expect(await sheetOf(answering({ ok: false, out: '' }), '/store/ab/abcd/deck.pdf', { pages: 3 })).toBeNull();
    expect([await sheetOf(probe, '/store/model.xlsx', BOOK), await sheetOf(probe, '/store/deck.pptx', { slides: 3 })]).toEqual([null, null]);
  });
});
