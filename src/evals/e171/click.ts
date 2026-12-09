// What E171's client reads off the sidebar to click a repo row and to know the click has landed, here because
// `client.ts` is a process's top level that nothing may import. Every host run read click→paint p95 at the 10 s
// ceiling with no stall anywhere: the client clicked the repo whose host E171 had crashed (`hosts.ts crashHost`),
// drawn on the plain ground like any other, whose `repo.attach` the daemon refuses (`repo-hosts.ts`) — so its
// row never took focus, and every few clicks one was a ceiling. A failed host's row is never clicked now, and a click
// is done when the row of the repo it named, wherever the list has since drawn it, is on the focus ground.
import { TRACK, THUMB } from '../../ui/screens/scroll.js';
import { sleep } from '../../core/time.js';
import type { Client as App } from '../../engine/loop.js';
import { groundAt, LEFT_DOWN, sgr, SIDEBAR } from '../e77/stand.js';
import { inputToPaint } from '../e91/stand.js';

/** A column inside the sidebar's rows, past the marks they open with. */
const IN_ROW = 5;

/** The rule that closes the repos' half of the sidebar, a full width of it. */
const RULE = /^─+$/u;
/** What a repo whose host failed says on its second row (`cockpit-sidebar.ts HOST_FAILED`). */
const HOST_FAILED = 'host failed';
/** A worktree's row opens with this before its mark (`cockpit-sidebar.ts CHILD`). */
const CHILD = '└─ ';
/** The fold toggle a repo with worktrees ends its first row with. */
const TOGGLE = /\s*[▸▾]$/u;

/** A repo's entry as the frame draws it: the row a click lands on, the name on it, whether it is the repo you are
 *  on, and whether its host failed — a repo the daemon will not attach, whose click can never land. */
type RepoRow = { readonly y: number; readonly name: string; readonly focused: boolean; readonly failed: boolean };

// The last sidebar column can be its scrollbar, which is decoration rather than part of a repo or status.
const sidebarOf = (line: string | undefined): string => {
  const text = (line ?? '').slice(SIDEBAR.from, SIDEBAR.to);
  return text.endsWith(TRACK) || text.endsWith(THUMB) ? text.slice(0, -1) : text;
};

/** The name after the mark: ` ○ ra` is `ra`, a worktree's ` └─ ○ fix` is `fix`. */
const nameOf = (line: string): string => {
  const text = sidebarOf(line).trim().replace(TOGGLE, '');
  const marked = text.startsWith(CHILD) ? text.slice(CHILD.length) : text;
  return marked.slice(marked.indexOf(' ') + 1).trim();
};

/** The repos' own rows: above the rule, each repo's first row opens with its mark one column in, where its branch
 *  line, the blanks and the edges do not. The sidebar's own ground is the repos header's (row 0), so a row on
 *  another is the one you are on — read off the header, never off what most rows share. */
const repoRows = (app: App): readonly RepoRow[] => {
  const frame = app.frame();
  const end = frame.findIndex((line, y) => y > 0 && RULE.test(sidebarOf(line)));
  const plain = groundAt(app, { x: IN_ROW, y: 0 });
  return frame
    .slice(0, end < 0 ? frame.length : end)
    .flatMap((line, y) => (y > 0 && line.startsWith(' ') && (line[1] ?? ' ') !== ' ' ? [y] : []))
    .map((y) => ({ y, name: nameOf(frame[y] ?? ''), focused: groundAt(app, { x: IN_ROW, y }) !== plain, failed: sidebarOf(frame[y + 1]).trim().startsWith(HOST_FAILED) }));
};

/** Whether the frame shows `name`'s repo in front: the Briefy pane's own title, on the row under the tab strip. The
 *  Briefy tab said it too (`briefy · name`) until 2026-11-28, when the tab was cut to `briefy` alone — every reader
 *  of "which repo is this" reads it here, so the next change to that row is made in one place (R7). */
export const showsRepo = (frame: readonly string[], name: string): boolean => frame[1]?.includes(`┌ ${name} `) === true;

/** The rows a click would select: not the one you are on — a click there changes nothing to wait for — nor one
 *  whose host failed, nor one whose name another row shares, since the click could not say which had landed. */
export const toClick = (app: App): readonly number[] => {
  const rows = repoRows(app);
  return rows.filter((r) => !r.focused && !r.failed && r.name !== '' && rows.filter((o) => o.name === r.name).length === 1).map((r) => r.y);
};

/** Whether the repo a click named is the one you are on: its row, wherever the list now draws it — `repos.list`
 *  re-sorts as the work moves — is on the focus ground. Another repo's focus, or a frame for something else, is not it. */
const selected = (app: App, name: string): boolean => repoRows(app).some((r) => r.name === name && r.focused);

/** One click on the eligible repo at row `y`, as a person's: pressed on its row, timed from the press to the frame its repo
 *  is selected in, and let go. Two rooms and eight workers repaint on their own, so the next write of any cause is
 *  not the click's; a frame that has not come by `ceilingMs` is the reading, and past it the wait lets go at the
 *  next write. Null where the frame offers no such row to click — one you are on, a failed host's, or none. */
export const clickOn = async (st: Parameters<typeof inputToPaint>[0] & { readonly app: App }, y: number, ceilingMs: number): Promise<number | null> => {
  const row = repoRows(st.app).find((r) => r.y === y);
  if (row === undefined || !toClick(st.app).includes(y)) return null;
  const name = row.name;
  const at = performance.now();
  const landed = (): boolean => selected(st.app, name) || performance.now() - at > ceilingMs;
  const ms = await Promise.race([inputToPaint(st, sgr(LEFT_DOWN, IN_ROW, row.y), landed), sleep(ceilingMs).then(() => ceilingMs)]);
  st.term.feed(sgr(LEFT_DOWN, IN_ROW, row.y, 'm'));
  return ms;
};
