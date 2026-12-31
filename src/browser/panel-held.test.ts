import { describe, expect, it } from 'vitest';
import { charsOf, isSentAs, lineOf, nameFor, notTaken, signAfter, takes } from '../../extension/panel-held.js';
import { LOCAL_PICTURE_CHARS } from './sizes.js';

const png = (name: string, size = 1000) => ({ name, type: 'image/png', size });
const NONE = { count: 0, chars: 0 };

describe('the pictures the side panel composer holds for the next line', () => {
  it('takes PNG and JPEG pictures and names each file it leaves for not being one', () => {
    expect(takes([png('a.png'), { name: 'b.jpg', type: 'image/jpeg', size: 10 }], NONE)).toEqual({ taken: [png('a.png'), { name: 'b.jpg', type: 'image/jpeg', size: 10 }], refused: null });
    expect(takes([{ name: 'report.pdf', type: 'application/pdf', size: 10 }, png('a.png')], NONE)).toEqual({ taken: [png('a.png')], refused: 'report.pdf was not added: only PNG and JPEG pictures can be added here. Drop other files on the chat in the terminal.' });
    expect(takes(['x.webp', 'y.gif', 'z.txt'].map((name) => ({ name, type: 'image/webp', size: 1 })), NONE).refused).toBe('x.webp, y.gif and z.txt were not added: only PNG and JPEG pictures can be added here. Drop other files on the chat in the terminal.');
  });

  it('holds at most four and counts those it leaves past them', () => {
    expect(takes([png('e.png')], { count: 4, chars: 0 })).toEqual({ taken: [], refused: 'One picture was not added: a line carries at most 4 pictures.' });
    const six = takes(['1', '2', '3', '4', '5', '6'].map((n) => png(`${n}.png`)), NONE);
    expect([six.taken.length, six.refused]).toEqual([4, '2 pictures were not added: a line carries at most 4 pictures.']);
  });

  it('says before sending which picture would take the line past what the socket carries', () => {
    const near = { count: 1, chars: LOCAL_PICTURE_CHARS - charsOf(3000) };
    expect(takes([png('fits.png', 3000)], near)).toEqual({ taken: [png('fits.png', 3000)], refused: null });
    expect(takes([png('big.png', 3001), png('small.png', 3)], near)).toEqual({ taken: [png('small.png', 3)], refused: 'big.png was not added: one line\'s pictures together can be at most 11 MB.' });
  });

  it('says every reason at once', () => {
    expect(takes([png('a.png'), { name: 'n.txt', type: 'text/plain', size: 1 }, png('b.png')], { count: 3, chars: 0 }).refused).toBe('n.txt was not added: only PNG and JPEG pictures can be added here. Drop other files on the chat in the terminal. One picture was not added: a line carries at most 4 pictures.');
  });

  it('names a pasted picture and numbers a second of a name', () => {
    expect([nameFor([], null), nameFor(['pasted picture'], null), nameFor(['a.png', 'a.png 2'], 'a.png'), nameFor(['a.png'], 'b.png')]).toEqual(['pasted picture', 'pasted picture 2', 'a.png 3', 'b.png']);
  });

  it('sends a line of pictures alone under their names', () => {
    expect([lineOf('', ['screenshot.png']), lineOf('', ['a.png', 'pasted picture']), lineOf('What is wrong here?', ['a.png'])]).toEqual(['screenshot.png', 'a.png, pasted picture', 'What is wrong here?']);
  });

  it('knows its line in the turn the daemon began, after the mentions of its pictures', () => {
    const sent = { input: 'What is wrong here?', pictured: true as const };
    expect([isSentAs(sent, 'What is wrong here? @~/.briefy/drops/1-sent-1.png'), isSentAs(sent, 'What is wrong here?'), isSentAs({ input: sent.input }, 'What is wrong here? @~/x.png'), isSentAs(sent, 'What is wrong')]).toEqual([true, true, false, false]);
    // Where no picture went, an "@" the user typed after the same words is another line.
    expect(isSentAs({ input: 'Ask' }, 'Ask @design about the header')).toBe(false);
    // With pictures, only the mentions after a space follow the words.
    expect([isSentAs(sent, 'What is wrong here? And there?'), isSentAs(sent, 'What is wrong here?@~/x.png')]).toEqual([false, false]);
  });

  it('holds pictures only where the daemon said first that it takes them', () => {
    expect([signAfter('unknown', 'takes'), signAfter('unknown', 'rows'), signAfter('takes', 'rows'), signAfter('drops', 'line')]).toEqual(['takes', 'drops', 'takes', 'drops']);
    expect(notTaken(['screenshot.png'])).toBe('screenshot.png was not added: this Briefy does not take pictures from the side panel yet. Updating Briefy does.');
    expect(notTaken(['a.png', 'pasted picture'])).toBe('a.png and pasted picture were not added: this Briefy does not take pictures from the side panel yet. Updating Briefy does.');
  });
});
