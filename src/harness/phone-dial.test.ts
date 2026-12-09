// A phone lowers a project's dial, never raises it (the owner, 2026-11-25): the ladder and the words, on their own.
import { describe, expect, it } from 'vitest';
import { phoneRefusal } from './front-commands.js';
import type { Profile } from './modes.js';
import { phoneDialRefusal } from './phone-dial.js';

const open = (now: Profile): Profile[] => (['full-auto', 'auto-edits', 'manual', 'plan'] as const).filter((to) => phoneDialRefusal(to, now) === null);

describe('where a phone may move the dial', () => {
  it('is each position that asks as much or more, never full-auto', () => {
    expect(open('full-auto')).toEqual(['auto-edits', 'manual', 'plan']);
    expect(open('auto-edits')).toEqual(['auto-edits', 'manual', 'plan']);
    expect(open('manual')).toEqual(['manual', 'plan']);
    expect(open('plan')).toEqual(['plan']);
  });

  it('refuses a raise in plain words, lets a read and an unknown word through to the command, and moves nothing it cannot place', () => {
    expect(phoneDialRefusal('manual', 'full-auto')).toBeNull();
    expect(phoneDialRefusal('auto-edits', 'manual')).toBe('/mode auto-edits is not something a phone may do — a phone moves the dial only toward more asking; auto-edits is set at your Mac. It is at manual; from a phone it can go to manual · plan.');
    expect(phoneDialRefusal('', 'full-auto')).toBeNull();
    expect(phoneDialRefusal('turbo', 'manual')).toBeNull();
    expect(phoneDialRefusal('plan', null)).toBe('/mode plan is not something a phone may do — a phone moves the dial only toward more asking; plan is set at your Mac.');
  });

  it('is what a turn from a phone is held to', () => {
    expect(phoneRefusal('/mode full-auto', 'full-auto')).toMatch(/^\/mode \S+ is not something a phone may do — a phone moves the dial only toward more asking/u);
    expect(phoneRefusal('/mode manual', 'auto-edits')).toBeNull();
    expect(phoneRefusal('/mode manual')).toMatch(/^\/mode \S+ is not something a phone may do — a phone moves the dial only toward more asking/u);
  });
});
