# Terminal output while the screen is owned

The painter's previous grid is valid only while everything else preserves the screen and cursor.
Semantic shell marks belong to the linear screen-reader conversation. `notify` defaults to no marks;
the client and painter fixture pass their existing capabilities once. Start, chat turn end and hand-over
all use that notifier. No call site repairs a mark with a cursor move.

The two leading installed CLI clients emit no semantic marks or pointer-shape OSC; one of them emits progress OSC.
Briefy follows their semantic-mark policy on the alternate screen. Pointer shapes and progress remain
because the exact terminal handlers below only change GUI state.

## Root cause: Ghostty 1.3.1

These are quotations from the actual tagged source, downloaded and read on 2026-10-24.
Paths below are relative to [Ghostty v1.3.1](https://github.com/ghostty-org/ghostty/tree/v1.3.1).

- `src/terminal/osc/parsers/semantic_prompt.zig:314-315`:
  `'A' => fresh_line: { parser.command = .{ .semantic_prompt = .init(.fresh_line_new_prompt) };`
  The same parser maps `L` to `fresh_line` at line 349.
- `src/terminal/Terminal.zig:1175-1179`:
  `.fresh_line => try self.semanticPromptFreshLine()`; for a new prompt,
  `// "First do a fresh-line."` then `try self.semanticPromptFreshLine();`.
- `Terminal.zig:1306-1309`:
  `if (self.screens.active.cursor.x == left_margin) return;`
  `self.carriageReturn();`
  `try self.index();`

A hidden cursor is still a cursor. The emitter ends a hidden-cursor frame wherever its last changed
cell was written (`src/engine/emit.ts:182-196`); its next diff uses the unshifted previous grid
(`emit.ts:200-206`). At the bottom row, the prompt mark can therefore scroll unchanged cells while
moving cells continue to appear correctly. Neither the replay VT nor headless xterm models this
fresh-line effect. Grid agreement alone was not evidence of safety.

## Pictures

`src/ui/paint/image.ts` adds `C=1` to the first kitty transmit-and-place chunk. Ghostty
`src/terminal/kitty/graphics_command.zig:520` defaults to
`cursor_movement: CursorMovement = .after`; lines 580-584 parse `C` as
`0 => .after, 1 => .none`. `graphics_exec.zig:261-269` says
`.none => {}` and, for `.after`, `for (0..size.rows) |_| terminal.index()`.
Kitty deletion only calls `storage.delete(...)` (`graphics_exec.zig:283-292`).

Pane placement first clips columns and rows to its visible field and canvas in
`src/ui/screens/cockpit-panes.ts`. On kitty the painter sends each picture once under an id and
places it by that id (`kittyFrame` in `src/ui/images.ts`), clearing every placement only when the whole grid is redrawn.
iTerm2 and sixel pictures go through `pictureBytes` there. That shared path checks positive integral dimensions and coordinates, clips to the screen, and uses
the existing `placedAt` save/position/restore wrapper. Empty or out-of-screen boxes draw nothing.
Kitty can occupy the final row; advancing protocols leave it untouched.

The [iTerm2 protocol](https://github.com/gnachman/iterm2-website/blob/master/source/_includes/3.7/documentation-images.md)
says dimensions without a suffix are “N character cells” and aspect preservation fills the specified
width and height “as much as possible without stretching.” Its actual implementation,
[`sources/InlineImages/VT100InlineImageHelper.m`](https://github.com/gnachman/iTerm2/blob/0139844e77721d2d5e1412a946d9ce9b0f8d260e/sources/InlineImages/VT100InlineImageHelper.m),
lines 381-383, uses `*heightPtr = _height` for cell units; lines 542-548 loop over image rows and
call `[self.delegate inlineImageAppendLinefeed]` when `y > 0`. Line 559 advances `grid.cursorX`.
There is no cursor-preserving option in the cited protocol's parameter table. We bound the cell
rectangle above the final screen row and restore the saved cursor after the image.

The [xterm control-sequence reference](https://github.com/ThomasDickey/xterm-snapshots/blob/master/ctlseqs.txt),
lines 3491-3493, quotes DEC STD 070: devices “will scroll when advancing the Sixel active position past
the bottom margin.” DECSDM has conflicting historical meanings (lines 3474-3488), so toggling it is
not a portable preservation switch. The actual [xterm sixel implementation](https://github.com/ThomasDickey/xterm-snapshots/blob/master/graphics_sixel.c),
lines 297-300, computes the new text row using image pixel height and `FontHeight(screen)`;
lines 328-330 call `xtermScroll` while that row exceeds the bottom margin.
Sixel therefore waits for startup `CSI 16 t` cell metrics, scales pixels within both pane dimensions,
rounds its height budget down to a six-pixel band, omits the trailing band newline, and stays above
the screen's last row. Missing or invalid metrics draw no sixel. DA1 and metrics may arrive in either
order; a later DA1 cannot downgrade a successful kitty reply. No per-frame query or poll was added.
Late metrics invalidate the existing composed-plan cache so an unchanged text plan still reaches
picture placement. The differ emits no extra text-frame bytes for that unchanged grid.

## All other retained writes

The following audit covers `notify`, `paint`, `select`, `terminal`, cached startup and their callers.
Every Ghostty reference in this table is `src/termio/stream_handler.zig` at v1.3.1 unless stated.
The full bodies were read, including the mode switch's cursor-moving cases; those modes are not sent.

| Output | Actual handler and cursor-safety evidence |
| --- | --- |
| OSC 0 title | `windowTitle:996-1025`: copies the title and calls `self.surfaceMessageWriter(.{ .set_title = buf });`. |
| OSC 9 notice | `showDesktopNotification:1427-1442`: copies text into `desktop_notification`, then `self.surfaceMessageWriter(message);`. |
| BEL | `bell:555-556`: `self.surfaceMessageWriter(.ring_bell);`. |
| OSC 22 shape and startup query | `setMouseShape:1027-1037`: sets `self.terminal.mouse_shape` and sends `.set_mouse_shape`; no text cursor operation. |
| OSC 9;4 progress | `progressReport:1548-1549`: `self.surfaceMessageWriter(.{ .progress_report = report });`. |
| OSC 11 ground, OSC 111 reset | `colorOperation:1204-1423`: `.background => self.terminal.colors.background.set(set.color)` at 1234; reset at 1281; GUI `.color_change` and reply messages only. |
| OSC 52 clipboard | `clipboardContents:1039-1067`: `.clipboard_read` or `.clipboard_write` surface messages only. |
| Mouse 1000/1003/1006, focus 1004, paste 2004 | `setMode:675-803`: `self.terminal.modes.set(mode, enabled)`; focus sends `.focused`, mouse changes flags and shape; paste reaches `else => {}`. |
| Wrap 7, cursor visibility 25, SGR reset | The mode switch stores wrap/visibility without cursor movement. SGR changes pen attributes. Wrap is disabled only inside alternate-screen ownership and restored on release. |
| Kitty keyboard push/pop | Action dispatch at 291-298 only calls `kitty_keyboard.push(value.flags)` / `.pop(...)`. |
| DECRQM 2026 | `requestMode:602-618` formats the existing mode into `CSI ... $y`, then `self.messageWriter(msg);`. |
| DA1 | `deviceAttributes:813-837` sends `.write_stable = "\x1B[?62;22;52c"` or the clipboard-denied variant. |
| CSI 16 t | `sendSizeReport:1446-1450`: `.csi_16_t => self.messageWriter(.{ .size_report = .csi_16_t })`. |
| Kitty image probe | `src/terminal/kitty/graphics_exec.zig:94-114`: “does not persist any of the command to the terminal state”; `query` loads and responds without displaying. |
| DEC 2026 frame brackets | `setMode:742-743` only sends `.start_synchronized_output`; existing frame bytes remain unchanged. |
| ESC 7 / ESC 8 around pictures | `saveCursor:927-929` / `restoreCursor:931-933` delegate to the terminal's save/restore. Their enclosed positioning is bounded and graphics cannot scroll. |
| OSC 8 hyperlinks inside frames | `startHyperlink:805-806` / `endHyperlink:809-810` change hyperlink attributes on the active screen. |

Alternate-screen enter/leave, hand-over and full repaint are ownership transitions, not incidental writes.
Programs inherited during hand-over run after release; crash diagnostics and parting lines are printed
after close. The cached startup's `connecting…` line now goes through `composeRow` and `emit`, replacing
the separate CUP/text/erase write. While that cached screen is owned, daemon boot output uses a silent
`BootStream`; errors close the preview before printing. The four-second blank-screen stderr hint is
retained: it names a possible macOS permission prompt and recommends `briefy doctor`. Its `painted`
flag is set by `onReady`, synchronously after `painter.paintNow()` (`src/engine/loop.ts:357-358`).
The painter begins with `prev = null` (`src/engine/paint.ts:99`), so the first frame emits RESET,
CSI 2J and every cell (`src/engine/emit.ts:200-206`). Any scroll from the pre-paint hint is erased
before a diff can rely on that grid. No hint is written after readiness; this is a pre-paint
diagnostic, not the cause of the OSC 133 scroll corruption. The connecting frame remains visible.

## Shared contracts and verification

Readers inventoried before finalizing the changes:

- `notify`: production `engine/loop.ts`; painter fixture `engine/loop-fixture.ts`; no-op notifiers in
  `engine/{dock,effects,refresh,paint}.test.ts`; reader-specific `evals/e62/run.ts` now opts in explicitly.
  `Notifier.turn` readers are `ui/live.ts`, client start in `engine/loop.ts`, and hand-over in `engine/paint.ts`.
- `imagesReply`: only `engine/paint.ts` and `ui/images.test.ts`. It now returns a protocol, validated
  cell metrics, or null. The input decoder classifies the metric reply as a reply rather than a key.
- `ASK_IMAGES`: `engine/terminal.ts` and `ui/images.test.ts`; lifecycle and input tests cover the new
  one-time query/reply. No new timer, scheduling layer, read per frame or disabled motion.
- `pictureBytes`: production `engine/paint.ts`, plus `ui/images.test.ts` and `engine/pictures.test.ts`.
  `inlineImage` and `placedAt`: only `ui/images.ts`; the separate files-preview protocol path is gone.
- `scaled`: `ui/images.ts` and `ui/paint/sixel.test.ts`; its optional height limit retains old width-only calls.
- VT `Terminal.write`: worker/pane interpreters and their fixtures keep one-argument calls. Only the
  existing `everyFrame` guard and `core/vt.test.ts` use the optional sequence observer. Production
  pending-buffer limits are unchanged; observing tests retain even large split strings for inspection.
- Startup `BootStream`: `boot-line.ts`, `start.ts` and `boot-line.test.ts` already use this structural
  stream; `connectOrStart` callers in open, CLI, freshen and restart keep their ordinary real streams.

### One frame guard

The `everyFrame` guard lives in `src/engine/drive-fixture.ts`, and the resumed-room regression in
`src/engine/reconnect.test.ts` uses it. It is one guard: its drawn-frame/once/order checks, with
`frameProblem` extraction and write-by-write backlog replay so the byte observer also inspects earlier output.

The combined `everyFrame` checks actual drawn grids, duplicate labels and row order. Its VT observer
also rejects between-frame text/motion, OSC 133 (including A and L), LF/VT/FF, IND/NEL/RI, SU/SD,
IL/DL and kitty placements without C=1. Parsed sequences may span writes; picture save/restore state
also spans writes. Neither a large control-string payload nor a replay interpreter that ignores
terminal-side graphics can conceal unsafe bytes. This observer is used by tests only.

The alternate-screen chat regression was run red before the notifier change: it received C, D;0 and A
instead of zero marks. Reader expectations remain those exact bytes, including start and hand-over.
Nearby tests cover clipping, dimensions, all protocols, preview routing, input parsing and guard rejection.
