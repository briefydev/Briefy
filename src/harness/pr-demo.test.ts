// A PR's film is told what to show and the words it may name, in whatever language the app is written (the owner,
// 2026-09-26): the task's Accept lines a screen can show, and the text the change adds in quotes or between tags.
import { describe, expect, it } from 'vitest';
import { demoWords, showsOf, shownWords } from './pr-demo.js';

const BRIEF = [
  'Build Orders page with status tabs and a table',
  'Spec:',
  'Size: small',
  'Accept: WHEN this task is done, THE SYSTEM SHALL the change is committed on the task branch',
  'Accept: WHEN a status tab is clicked, THE SYSTEM SHALL filter the table to show only orders with that status',
  'Accept: WHEN the existing test suite is run, THE SYSTEM SHALL pass without regressions',
  'Accept: WHEN no order matches the tab, THE SYSTEM SHALL show the empty state',
  'Omission: WHEN the new path fails, THE SYSTEM SHALL report the error',
].join('\n');

/** One added line per language a film runs, a test and an import beside them, as `git diff -U0` prints them. */
const DIFF = [
  '+++ b/src/pages/Orders.tsx',
  "+import { useState } from 'react';",
  '+      <button className="px-3 py-1 rounded-md" aria-label="Filter by status">Pending</button>',
  '+      <p className="text-sm">No orders match this status</p>',
  '+      <span className="mt-md text-textMuted-light dark:text-textMuted-dark">Sign-in</span>',
  '+      <input placeholder="Search orders…" type="text" />',
  '+      <div className="flex flex-col gap-xs">',
  '+++ b/src/components/Profile.vue',
  '+  <button @click="save">Save changes</button>',
  '+++ b/public/index.html',
  '+  <h1>Admin dashboard</h1>',
  '+++ b/src/main.rs',
  '+    println!("Hello, {}!", name);',
  '+++ b/cmd/greet/main.go',
  '+	fmt.Println("Usage: greet <name>")',
  '+++ b/app/cli.py',
  '+    print(f"Total: {len(orders)} orders")',
  '+++ b/src/pages/Orders.test.tsx',
  "+  expect(screen.getByText('Only in a test')).toBeTruthy();",
].join('\n');

describe('what a film is told to show', () => {
  it('is the Accept lines a screen can show — never the commit, the tests or an omission', () => {
    expect(showsOf(BRIEF)).toEqual([
      'when a status tab is clicked, it should filter the table to show only orders with that status',
      'when no order matches the tab, it should show the empty state',
    ]);
    expect(showsOf('a line with no spec')).toEqual([]);
  });

  it('names the words the change puts on a screen, in every language, and none from its tests or imports', () => {
    const words = shownWords(DIFF, (path) => !path.includes('.test.'));
    expect(words.text).toEqual(['Pending', 'No orders match this status', 'Sign-in', 'Save changes', 'Admin dashboard', 'Hello, …!', 'Usage: greet <name>', 'Total: … orders']);
    // What names a control is kept apart: a screen reader's name and a field's prompt are never the page's text (run 14).
    expect(words.labels).toEqual(['Filter by status', 'Search orders…']);
    // A class list — a theme's camel-cased one too — a key and an import specifier are code, not a screen's words.
    for (const code of ['px-3 py-1 rounded-md', 'text-sm', 'mt-md text-textMuted-light dark:text-textMuted-dark', 'flex flex-col gap-xs', 'text', 'react', 'save', 'Only in a test']) expect([...words.text, ...words.labels]).not.toContain(code);
  });

  it('is said to the walk as what to show, the text it may expect and the names it may act by', () => {
    expect(demoWords({ shows: [], text: [], labels: [] })).toBe('');
    const said = demoWords({ shows: ['when a tab is clicked, it should filter'], text: ['Pending', 'Save changes'], labels: ['Collapse sidebar'] });
    expect(said).toContain('Show these one after another, as far as the page lets you: when a tab is clicked, it should filter.');
    expect(said).toContain('Text the change puts on the screen: "Pending", "Save changes".');
    expect(said).toContain('Names it gives its controls, to click or type into by — never text to expect: "Collapse sidebar".');
    expect(said).toContain('Name only these and what you can see, never a word you guessed.');
  });
});
