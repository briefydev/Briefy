// **The model a room's CLI is on now, and its effort** (the owner, 2026-10-05: "inside the room i can see model gpt 5.6
// terra medium but outside i see old gpt 5.6 sol since i changed it from room"; "dont take shortcuts"). A room opens on
// what the `+` form chose, and its row said that for good — while `/model` and `/effort` inside the CLI moved it. Each
// CLI was driven on a terminal with a private home (2026-10-05) to find where a choice lands, and three places together
// cover every one, each at its own moment:
//
// - **Its settings file, the instant you choose** — the choice saved as your default. Codex 0.160.0 writes `model` and
//   `model_reasoning_effort` to `config.toml`; the first CLI 2.1.289 writes `"model"` (an alias: `"fable"`) and, for
//   `/effort`, `"modelSettings": {"<model>": {"effortLevel": …}}` to `settings.json`. A room's home is its own, so the
//   file is the room's. What it held as the room opened is your own config copied in — the baseline, never news.
// - **The line it prints, the instant you choose** — the choice that reaches no file: Codex's "for this session only"
//   (`s` on its effort screen) prints `Model changed to gpt-6-astra low for this session only` and writes nothing.
//   Read off the room's own screen, each line once, by the row it was drawn on (`room-refusal.ts freshOn`).
// - **Its record of the turn, at each turn's end** — the ground truth: what the turn actually ran on, whichever way it
//   was chosen. Codex's rollout carries a `turn_context` per turn; the first CLI's session log an assistant record with
//   `message.model` and `effort`.
//
// One reading for all three: a choice is told when it differs from the last one told. The settings file and the printed
// line are what you see the moment you choose; the turn's record corrects either at the turn's end — an alias becomes
// the model's own name, and a choice that happened to equal the baseline is still caught.
import { statSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';
import { attempt } from '../core/result.js';
import { isObject } from '../core/schema.js';
import type { WorkerScreen } from './adapter.js';
import { writtenText } from './jail-written.js';
import { freshOn } from './room-refusal.js';
import type { Chosen } from './room-cli.js';

/** Where a CLI keeps the choice you made inside it: its settings file in its home (`path`, read by `read`); the line it
 *  prints as you choose (`said`: a global, multiline pattern whose first group is `<model>[ <effort>]`); and what its
 *  own record says the last turn ran on (`turn`). Each absent where the CLI has none. */
export type ChosenSources = {
  readonly file?: { readonly path: string; readonly read: (text: string) => Chosen };
  readonly said?: RegExp;
  readonly turn?: () => Chosen;
};

/** What the room tells the watch: the screen moved, a turn ended, the room closed. */
export type ChosenWatch = { readonly moved: () => void; readonly turnEnded: () => void; /** A choice another source read off the CLI — its status line names the model from the session's first second (task row 115). */ readonly told: (c: Chosen) => void; readonly close: () => void };

/** How long a run of writes, or a turn's last records, is let settle before it is read. */
const SETTLE_MS = 150;
/** How often the file is looked at behind its watch, which can miss a write (`onWritten`). */
const POLL_MS = 1000;

const same = (a: Chosen, b: Chosen): boolean => a.model === b.model && a.effort === b.effort;

/** A choice from what a line said: `gpt-6-astra low` → the model, and its effort where one follows. */
export const saidChoice = (said: string): Chosen => {
  const [model, effort] = said.trim().split(/\s+/u);
  return { ...(model === undefined || model === '' ? {} : { model }), ...(effort === undefined ? {} : { effort }) };
};

/** **A file, written**: `then` runs once a run of writes to `path` has settled, until the returned close. The folder is
 *  watched, not the file, since a CLI that writes a new file and renames it over the old leaves a file watch on
 *  nothing — and a file not written yet is watched for all the same.
 *
 *  The watch can miss a write: on macOS its event never came for a model chosen 73 ms after the watch started, in 15 s
 *  of waiting (rooms.test.ts, 2026-10-13: 1 run in 8 red), as `progress.ts` found for a worktree. So the file is looked
 *  at every POLL_MS as well, and a write the watch missed is read like one it heard: late by at most a poll, never lost. */
export const onWritten = (path: string, then: () => void): (() => void) => {
  let timer: NodeJS.Timeout | null = null;
  let seen = stamp(path);
  const changed = (_event: string, name: string | null): void => {
    if (name !== null && name !== basename(path)) return;
    seen = stamp(path);
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      then();
    }, SETTLE_MS);
    timer.unref();
  };
  const poll = setInterval(() => {
    if (timer === null && stamp(path) !== seen) changed('poll', null);
  }, POLL_MS);
  poll.unref();
  const watcher = attempt((): FSWatcher => watch(dirname(path), changed));
  if (watcher.ok) watcher.value.unref();
  return () => {
    clearInterval(poll);
    if (timer !== null) clearTimeout(timer);
    if (watcher.ok) watcher.value.close();
  };
};

/** The file as a stat sees it, '' where there is none: one write from the next, without reading it. A rename over it is
 *  a new inode. */
export const stamp = (path: string): string => {
  const s = attempt(() => statSync(path));
  return s.ok ? `${String(s.value.ino)}:${String(s.value.size)}:${String(s.value.mtimeMs)}` : '';
};

/** A settings file, watched until closed: `heard` gets what it holds each time it changes from what it held before.
 *  Its first reading is the baseline. */
const watchFile = (file: NonNullable<ChosenSources['file']>, heard: (c: Chosen) => void): (() => void) => {
  const now = (): Chosen => {
    const text = writtenText(file.path);
    return text === null ? {} : file.read(text);
  };
  let last = now();
  return onWritten(file.path, () => {
    const next = now();
    if (same(next, last)) return;
    last = next;
    heard(next);
  });
};

/** The printed line, looked for each time the screen moves, one look at a time: each place it was drawn is heard once,
 *  and what the screen held at the first look is old news. */
const watchSaid = (said: RegExp, screen: Pick<WorkerScreen, 'view'>, heard: (c: Chosen) => void): (() => void) => {
  const seen = new Set<number>();
  let first = true;
  let looking = false;
  let again = false;
  const look = (): void => {
    if (looking) {
      again = true;
      return;
    }
    looking = true;
    void screen.view().then((v) => {
      looking = false;
      const newest = v.ok ? freshOn(v.value, said, seen).at(-1) : undefined;
      if (!first && newest !== undefined) heard(saidChoice(newest.said));
      first = false;
      if (again) {
        again = false;
        look();
      }
    });
  };
  return look;
};

/** The three, watched as one: `chose` hears each choice that differs from the last one it heard. */
export const watchChosen = (sources: ChosenSources | undefined, screen: Pick<WorkerScreen, 'view'>, chose: (c: Chosen) => void): ChosenWatch => {
  let last: Chosen = {};
  const tell = (c: Chosen): void => {
    if (c.model === undefined || c.model === '' || same(c, last)) return;
    last = c;
    chose(c);
  };
  const unfile = sources?.file === undefined ? (): void => undefined : watchFile(sources.file, tell);
  const moved = sources?.said === undefined ? (): void => undefined : watchSaid(sources.said, screen, tell);
  let timer: NodeJS.Timeout | null = null;
  const turn = sources?.turn;
  return {
    moved,
    told: tell,
    turnEnded: () => {
      if (turn === undefined) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        tell(turn());
      }, SETTLE_MS);
      timer.unref();
    },
    close: () => {
      if (timer !== null) clearTimeout(timer);
      unfile();
    },
  };
};

/** A choice of what is known of it: a model, an effort, either, or neither. */
const chosenOf = (model: string | undefined, effort: string | undefined): Chosen => ({ ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) });

/** Codex's settings (`config.toml`): the model and the effort, as `/model` writes both at the top of the file. */
export const tomlChosen = (text: string): Chosen => chosenOf(tomlString(text, 'model'), tomlString(text, 'model_reasoning_effort'));

/** The first CLI's settings (`settings.json`): the model `/model` saved — an alias, `"fable"` — and the effort `/effort`
 *  saved for a model, kept per model under `modelSettings`. With no model saved, `/effort` alone names the model it was
 *  set for: the one entry there is. */
export const settingsChosen = (text: string): Chosen => {
  const s = jsonObject(text);
  const saved = typeof s['model'] === 'string' && s['model'] !== '' ? s['model'] : undefined;
  const per = isObject(s['modelSettings']) ? s['modelSettings'] : {};
  const key = settingsKey(Object.keys(per), saved);
  return chosenOf(saved ?? key, key === undefined ? undefined : effortIn(per[key]));
};

/** The `modelSettings` entry for the model saved — its own name, or the name an alias is part of — or, with none saved,
 *  the one entry there is. */
const settingsKey = (keys: readonly string[], saved: string | undefined): string | undefined =>
  saved === undefined ? (keys.length === 1 ? keys[0] : undefined) : keys.find((k) => k === saved || k.includes(saved));

/** An entry's `effortLevel`, where it has one. */
const effortIn = (entry: unknown): string | undefined => (isObject(entry) && typeof entry['effortLevel'] === 'string' ? entry['effortLevel'] : undefined);

/** A JSON file's text as an object, or an empty one where it is not one. */
const jsonObject = (text: string): Readonly<Record<string, unknown>> => {
  const parsed = attempt((): unknown => JSON.parse(text));
  return parsed.ok && isObject(parsed.value) ? parsed.value : {};
};

/** A TOML file's top-level string value — before its first table — or undefined. Enough for the two keys read here;
 *  nothing else of the file is parsed. */
export const tomlString = (text: string, key: string): string | undefined => {
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) return undefined;
    const eq = line.indexOf('=');
    if (eq < 0 || line.slice(0, eq).trim() !== key) continue;
    const value = line.slice(eq + 1).trim();
    const end = value.indexOf('"', 1);
    return value.startsWith('"') && end > 0 ? value.slice(1, end) : undefined;
  }
  return undefined;
};
