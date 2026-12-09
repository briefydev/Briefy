// Selection through stdin, the decoder, key routing and the rendered composer.
import { expect, it, vi } from 'vitest';
import { mount, noRun } from './loop-fixture.js';

const copied = vi.hoisted((): string[] => []);
vi.mock('./select.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./select.js')>();
  return { ...actual, copyText: (text: string, o: Parameters<typeof actual.copyText>[1]) => { actual.copyText(text, { ...o, run: () => { copied.push(text); } }); } };
});

const SHIFT_LEFT = '\u001b[1;2D';

it('replaces and backspaces a keyboard selection through the client input loop', () => {
  const { term, app, frame, fake } = mount();
  try {
    term.feed('select some');
    term.feed(SHIFT_LEFT.repeat('some'.length));
    term.feed('all');
    expect(frame()).toContain('❯ select all');
    term.feed(SHIFT_LEFT.repeat('all'.length));
    term.feed('\u007f');
    expect(frame()).toContain('❯ select');
    expect(frame()).not.toContain('select all');
    term.feed('\u001f');
    expect(frame()).toContain('❯ select all');
    noRun(fake);
  } finally {
    app.quit();
  }
});


it('Command+C copies a range without typing c, including with no range', () => {
  copied.length = 0;
  const { term, app, frame, fake } = mount();
  try {
    term.feed('keep');
    const original = frame();
    term.feed('\u001b[99;9u');
    expect(frame()).toBe(original);
    term.feed(SHIFT_LEFT.repeat('keep'.length));
    term.feed('\u001b[99;9u');
    expect(frame()).toContain('❯ keep');
    expect(frame()).not.toContain('❯ c');
    expect(copied).toEqual(['keep']);
    term.feed('x');
    expect(frame()).toContain('❯ x');
    noRun(fake);
  } finally {
    app.quit();
  }
});
