// Adding a tool = one file + one line here (R3).
import { act } from './act.js';
import { askUser } from './ask_user.js';
import { board } from './board.js';
import { browser } from './browser.js';
import { delegate } from './delegate.js';
import { device } from './device.js';
import { editFile } from './edit_file.js';
import { git } from './git.js';
import { github } from './github.js';
import { listFilesTool } from './list_files.js';
import { readFileTool } from './read_file.js';
import { recall } from './recall.js';
import { createRegistry, type Registry } from './registry.js';
import { remember } from './remember.js';
import { search } from './search.js';
import { shell } from './shell.js';
import { suggestNext } from './suggest_next.js';
import { ledgerRecord } from './record_ledger.js';

/** The front's three powers (tasks 2026-09-17 row 1): **know** — board, act(report/diff/trace), git reads, the
 *  files, the web through the paired Chrome (browser, T4), the user's own GitHub (github, 2026-09-24), the phone simulator (device, T22); **act** — act(kill/resume/drop/merge/pr/tell/mode/review),
 *  git administration and one command with the checkout read-only (shell); **delegate** — every code change. */
export const tools = (): Registry => createRegistry([board, act, git, delegate, remember, recall, askUser, readFileTool, search, listFilesTool, editFile, browser, github, device, shell, suggestNext, ledgerRecord]);

/** The front's tools as the daemon boots them: the seam's where an eval passed one (`BootOptions.registry`), else the
 *  daemon's own. Here rather than in `boot.ts`, which is at its line cap (R6). */
export const toolsFor = (seam?: Registry): Registry => seam ?? tools();
