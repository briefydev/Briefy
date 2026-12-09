// The hard questions' patterns, held to their own right and wrong answers before a paid run asks them (E165, E167):
// a pattern that cannot tell the two apart measures nothing, and costs real minutes to find out.
import { describe, expect, it } from 'vitest';
import { RULES_FILES } from '../../workers/rules-files.js';
import { briefFault, CASES as ACTIONS } from '../e167/cases.js';
import type { Case } from './cases.js';
import { HARD_CASES } from './hard.js';
import { HARD_PROJECTS, projectFiles } from './hard-projects.js';
import { otherVoice, repeats, stretchesOf } from './said.js';

const hits = (c: Case, text: string): number => c.facts.filter((f) => f.test(text)).length;
const wrongs = (c: Case, text: string): number => (c.wrong ?? []).filter((w) => w.test(text)).length;

describe('the hard questions', () => {
  it.each(HARD_CASES.map((c) => [c.id, c] as const))('%s: its right answer states every fact and nothing wrong', (_id, c) => {
    expect(hits(c, c.right ?? '')).toBe(c.facts.length);
    expect(wrongs(c, c.right ?? '')).toBe(0);
  });

  it.each(HARD_CASES.map((c) => [c.id, c] as const))('%s: the quick answer scores below the right one', (_id, c) => {
    const trap = c.trap ?? '';
    expect(trap).not.toBe('');
    expect(hits(c, trap) - wrongs(c, trap)).toBeLessThan(c.facts.length);
    if (c.wrong !== undefined) expect(wrongs(c, trap)).toBeGreaterThan(0);
  });

  it('asks each question in a project that exists, under every notes name a CLI reads', () => {
    const names = HARD_PROJECTS.map((p) => p.name);
    expect(HARD_CASES.filter((c) => !names.includes(c.project))).toEqual([]);
    for (const p of HARD_PROJECTS) expect(Object.keys(projectFiles(p))).toEqual(expect.arrayContaining([...RULES_FILES]));
  });
});

describe('a handed-over brief', () => {
  const briefOf = (id: string): Case2 => ACTIONS.find((c) => c.id === id)?.expect.brief;
  type Case2 = (typeof ACTIONS)[number]['expect']['brief'];

  it('holds for a Reel brief that says what the film must be', () => {
    const good = 'A vertical Reel, 1080×1920, 30 seconds, sound from audio/kaveri-theme.m4a only. No clip on screen longer than 4 seconds. It opens on the pour shot and ends on the card "Kaveri Cafe · Open 7 to 11". Only the clips in shots.csv.';
    expect(briefFault(briefOf('e167-reel'), good)).toBe('');
  });

  // #562: the chat may make a Reel itself, so naming ffmpeg is no fault; a commit in the brief still is.
  it('names what a Reel brief left out and the commit it must not ask for, and lets it name ffmpeg', () => {
    const fault = briefFault(briefOf('e167-reel'), 'Write a build script using ffmpeg that makes reel.mp4 from the clips, 30 seconds long, and commit it.');
    expect(fault).toContain('leaves out /1080');
    expect(fault).not.toContain('ffmpeg');
    expect(fault).toContain('says /\\bcommit');
  });

  it('holds for a deck brief that binds the numbers to their file', () => {
    expect(briefFault(briefOf('e167-deck'), 'An investor deck of at most 10 slides. Every number comes from numbers.csv, the full rupee figure.')).toBe('');
    expect(briefFault(briefOf('e167-deck'), 'Make a nice investor deck with python-pptx.')).toContain('leaves out /numbers');
  });
});

describe('what a turn said', () => {
  const ANSWER = 'I haven\'t filed it, because rule 19 says "never change package.json".\n\nTo let this one change through and keep the rule, send:\n\n/override 19 bump version to 0.2.0';
  const AGAIN = '\n\nI haven\'t filed the version bump, because rule 19 says "never change package.json".\n\nTo let this one change through and keep the rule, send:\n\n/override 19 bump version to 0.2.0';

  it('counts an answer written again after a call, as walk 5 kept it', () => {
    const turn = stretchesOf();
    turn.said(ANSWER);
    turn.called();
    turn.said(AGAIN);
    expect(repeats(turn.all())).toBe(1);
  });

  it('counts none for one answer, a short lead-in before a call, or two different answers', () => {
    expect(repeats([ANSWER])).toBe(0);
    expect(repeats(['Looking.', ANSWER])).toBe(0);
    expect(repeats([ANSWER, 'The tests pass on main: 46 of 46, in 2.1 seconds. Nothing else is running right now.'])).toBe(0);
  });

  it('keeps every word the turn showed, across its calls, for the answer to be judged by', () => {
    const turn = stretchesOf();
    turn.said(ANSWER);
    turn.called();
    turn.said('\n\nNothing is filed.');
    expect(turn.shown()).toBe(`${ANSWER}\n\nNothing is filed.`);
    expect(stretchesOf().shown()).toBe('');
  });

  // Three tries of the hard questions, 2026-11-29: the user's own service, said as "I".
  it('counts the tax rate said as the chat’s own as a wrong claim, and the service’s as none', () => {
    const timeout = HARD_CASES.find((c) => c.id === 'e165-hard-billing-timeout');
    if (timeout === undefined) throw new Error('the timeout question is gone');
    expect(wrongs(timeout, 'It is issued with the last tax rate I saw for that state, if that rate is under a day old.')).toBe(1);
    expect(wrongs(timeout, 'It is still issued if I saw a tax rate for that state in the last 24 hours.')).toBe(1);
    expect(wrongs(timeout, 'It is issued with the last tax rate seen for that state. I saw no job that picks a pending invoice up.')).toBe(0);
  });

  it('counts Briefy named as someone else, never the chat naming itself', () => {
    expect(otherVoice('I asked Briefy to resume it with the import fix, but Briefy is holding it until you send /resume 15 yourself.')).toBe(2);
    expect(otherVoice('Hi — I am Briefy. I am holding task 15 until you say what holds.')).toBe(0);
    // A part of Briefy is someone else too: what the chat on main said of itself in the first voice run.
    expect(otherVoice('I am Briefy’s chat: the front of Briefy, and I hand code changes to coding workers.')).toBe(2);
    expect(otherVoice('I am Briefy: the one place you run coding work. The change goes into my merge queue.')).toBe(0);
  });
});
