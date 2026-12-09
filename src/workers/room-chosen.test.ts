// The model a room's CLI is on now, and its effort (the owner, 2026-10-05: "inside the room i can see model gpt 5.6
// terra medium but outside i see old gpt 5.6 sol"; "dont take shortcuts"). Every text here is what the CLI itself wrote or
// drew when driven on a terminal with a private home (Codex 0.160.0, the first CLI 2.1.289, 2026-10-05).
import { describe, expect, it } from 'vitest';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ok } from '../core/result.js';
import { looked, screenOf, tempDir, until } from './fixture.js';
import type { Chosen } from './room-cli.js';
import { onWritten, saidChoice, settingsChosen, tomlChosen, tomlString, watchChosen } from './room-chosen.js';

/** Codex's `config.toml` after `/model` saved GPT-6-Astra at low effort as the default. */
const CODEX_SAVED = 'model = "gpt-6-astra"\nmodel_reasoning_effort = "low"\n[tui]\nscreen_reader_detection_done = true\n';

/** Codex's screen after a choice made for this session only — which it writes nowhere else. */
const SESSION_ONLY = ['› /model', '• Model changed to gpt-6-astra low for this session only', '', '› Ask Codex to do anything'];
const PROMPT = ['╭────────────╮', '│ >_ Codex    │', '╰────────────╯', '› Ask Codex to do anything'];

describe('what each CLI writes of the choice you made inside it', () => {
  it('Codex: its config.toml’s top-level model and effort, nothing from a table', () => {
    expect(tomlChosen(CODEX_SAVED)).toEqual({ model: 'gpt-6-astra', effort: 'low' });
    expect(tomlString('[profiles.x]\nmodel = "not-this"\n', 'model')).toBeUndefined();
    expect(tomlChosen('model_provider = "x"\n')).toEqual({});
  });

  it('the first CLI: the model /model saved, and the effort /effort saved for it', () => {
    expect(settingsChosen('{"theme":"dark","model":"fable"}')).toEqual({ model: 'fable' });
    // /effort alone, as 2.1.289 wrote it: the one entry names the model it was set for.
    expect(settingsChosen('{"theme":"dark","modelSettings":{"claude-sonnet-5-5":{"effortLevel":"medium"}}}')).toEqual({ model: 'claude-sonnet-5-5', effort: 'medium' });
    // Both: the effort is the one kept for the model saved, an alias matched to its own name.
    expect(settingsChosen('{"model":"sonnet","modelSettings":{"claude-fable-5-1":{"effortLevel":"high"},"claude-sonnet-5-5":{"effortLevel":"low"}}}')).toEqual({ model: 'sonnet', effort: 'low' });
    expect(settingsChosen('not json')).toEqual({});
  });

  it('the line Codex prints: the model, and the effort where one follows', () => {
    expect(saidChoice('gpt-6-astra low')).toEqual({ model: 'gpt-6-astra', effort: 'low' });
    expect(saidChoice('gpt-6-astra')).toEqual({ model: 'gpt-6-astra' });
  });
});

/** A screen the test sets, and the choices a watch over the given sources heard. */
const rig = (sources: Parameters<typeof watchChosen>[0]) => {
  let shown: readonly string[] = PROMPT;
  const heard: Chosen[] = [];
  const w = watchChosen(sources, { view: () => Promise.resolve(ok(screenOf(shown, 100))) }, (c) => heard.push(c));
  const show = async (lines: readonly string[]): Promise<void> => {
    shown = lines;
    w.moved();
    await looked();
  };
  return { w, heard, show };
};

/** Writes until the watch hears it (task row 105). On macOS a write in the moment after `fs.watch` returns, before the
 *  watch is running, goes unheard: 12 of 60 at load 100, none 100 ms later. A CLI writes its choice seconds after a room
 *  opens, so only this test wrote in that moment. Writing the same text again is heard once, as the rest of it checks. */
const writtenUntilHeard = async (path: string, text: string, heard: () => boolean): Promise<boolean> => {
  for (let tries = 0; tries < 10; tries += 1) {
    writeFileSync(path, text);
    if (await until(heard, 300)) return true;
  }
  return false;
};

describe('a room watching where its CLI keeps the choice', () => {
  // 2026-10-13: the watch can miss a write (rooms.test.ts: a model chosen 73 ms after it started, never heard in 15 s).
  // Here it has nothing to watch at all, the folder made only later, so only the look behind it can hear the write.
  it('a write the watch never hears is heard all the same, a poll later', async () => {
    const home = await tempDir();
    const path = join(home, 'later', 'settings.json');
    let heard = 0;
    const close = onWritten(path, () => {
      heard += 1;
    });
    mkdirSync(join(home, 'later'));
    writeFileSync(path, '{"model":"m-2"}');
    expect(await until(() => heard === 1, 3000)).toBe(true);
    close();
  });

  it('the settings file: nothing for what it held as the room opened, each new choice once — a rename over it too', async () => {
    const home = await tempDir();
    const path = join(home, 'config.toml');
    writeFileSync(path, 'model = "gpt-5.6-sol"\n');
    const r = rig({ file: { path, read: tomlChosen } });
    expect(await writtenUntilHeard(path, CODEX_SAVED, () => r.heard.length === 1)).toBe(true);
    writeFileSync(path, CODEX_SAVED);
    mkdirSync(join(home, 'tmp'));
    writeFileSync(join(home, 'tmp', 'next'), 'model = "gpt-5.6-terra"\nmodel_reasoning_effort = "medium"\n');
    renameSync(join(home, 'tmp', 'next'), path);
    expect(await until(() => r.heard.length === 2, 3000)).toBe(true);
    r.w.close();
    expect(r.heard).toEqual([{ model: 'gpt-6-astra', effort: 'low' }, { model: 'gpt-5.6-terra', effort: 'medium' }]);
  });

  it('the printed line: a choice for this session only is heard as it is drawn, once — what the screen held at the start is old', async () => {
    const said = /Model changed to ([\w.-]+(?: [\w-]+)?)/gu;
    const r = rig({ said });
    await r.show(PROMPT);
    await r.show(SESSION_ONLY);
    await r.show(SESSION_ONLY);
    expect(r.heard).toEqual([{ model: 'gpt-6-astra', effort: 'low' }]);
    const old = rig({ said });
    await old.show(SESSION_ONLY);
    expect(old.heard).toEqual([]);
  });

  it('the turn’s record, at each turn’s end: the ground truth, told only where it says something new', async () => {
    let ran: Chosen = { model: 'gpt-5.6-sol', effort: 'medium' };
    const r = rig({ turn: () => ran });
    r.w.turnEnded();
    expect(await until(() => r.heard.length === 1, 1000)).toBe(true);
    r.w.turnEnded();
    ran = { model: 'gpt-5.6-terra', effort: 'medium' };
    r.w.turnEnded();
    expect(await until(() => r.heard.length === 2, 1000)).toBe(true);
    expect(r.heard).toEqual([{ model: 'gpt-5.6-sol', effort: 'medium' }, { model: 'gpt-5.6-terra', effort: 'medium' }]);
  });

  it('all three as one: the line seen first, the turn that confirms it says nothing more', async () => {
    const r = rig({ said: /Model changed to ([\w.-]+(?: [\w-]+)?)/gu, turn: () => ({ model: 'gpt-6-astra', effort: 'low' }) });
    await r.show(PROMPT);
    await r.show(SESSION_ONLY);
    r.w.turnEnded();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(r.heard).toEqual([{ model: 'gpt-6-astra', effort: 'low' }]);
  });
});
