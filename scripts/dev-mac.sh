#!/bin/bash
# The desk, in one command (macOS): two new terminal windows down the right-hand side — the live TUI, and the
# type/daemon watch under it — beside whatever your editor already is.
#
#   scripts/dev-mac.sh [repo]     repo the TUI attaches to (default: this checkout)
#
# It never touches your editor's window and never grows a window you already had open: the only two windows it
# places are the two it opens, at the size below, and re-running it replaces them rather than stacking more.
#   BRIEFY_DEV_COLS · BRIEFY_DEV_ROWS · BRIEFY_DEV_WATCH_ROWS   that size, in cells
#   BRIEFY_DEV_EDITOR                                           the editor command (default: code)
# Placement uses the terminal's own window-position flags first, then System Events for the exact corner. If
# macOS has not been told this terminal may control the computer, the windows still open where the flags put
# them — grant it in System Settings → Privacy & Security → Accessibility.
set -u
root=$(cd "$(dirname "$0")/.." && pwd)
repo=${1:-$root}
term=${BRIEFY_DEV_TERMINAL:-Ghostty.app}
code_bin=${BRIEFY_DEV_EDITOR:-code}
command -v "$code_bin" >/dev/null 2>&1 || code_bin="/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"

TUI_TITLE="briefy dev"
WATCH_TITLE="briefy watch"
# The menu bar, the gap between the two windows, and the right margin.
MENU=38
GAP=8
MARGIN=24
# The windows, in cells. 150 columns keeps the floor's wide layout (it narrows under 140).
COLS=${BRIEFY_DEV_COLS:-150}
TUI_ROWS=${BRIEFY_DEV_ROWS:-46}
WATCH_ROWS=${BRIEFY_DEV_WATCH_ROWS:-14}
# One cell of the terminal's default font in points, and the window's padding: what those cells come to.
CELL_W=8
CELL_H=19
PAD=16

bounds=$(osascript -e 'tell application "Finder" to get bounds of window of desktop' | tr -d ' ')
sw=$(echo "$bounds" | cut -d, -f3)
win_w=$((COLS * CELL_W + PAD))
tui_h=$((TUI_ROWS * CELL_H + PAD))
watch_h=$((WATCH_ROWS * CELL_H + PAD))
x=$((sw - win_w - MARGIN))
watch_y=$((MENU + tui_h + GAP))

open_window() { # open_window <title> <y> <rows> <command>
  local title=$1 y=$2 rows=$3 cmd=$4
  open -na "$term" --args \
    --title="$title" --window-save-state=never \
    --window-padding-x=0 --window-padding-y=0 \
    --window-position-x="$x" --window-position-y="$y" \
    --window-width="$COLS" --window-height="$rows" \
    -e /bin/bash -lc "$cmd"
}

# rect <mode> <title> <x> <y> <w> <h> — mode "set" puts the terminal window there, "get" only reads; both
# answer "x,y,w,h" for the window they found, or "not found". Only the two windows opened here are ever named,
# so nothing else on your screen can be moved by this.
rect() {
  osascript - "$@" <<'APPLESCRIPT' 2>/dev/null
on run argv
  set mode to item 1 of argv
  set wTitle to item 2 of argv
  set {x, y, w, h} to {item 3 of argv as integer, item 4 of argv as integer, item 5 of argv as integer, item 6 of argv as integer}
  tell application "System Events"
    repeat with p in (every process whose name is "ghostty")
      repeat with win in (every window of p)
        if name of win is wTitle then
          if mode is "set" then
            set position of win to {x, y}
            set size of win to {w, h}
          end if
          set {px, py} to position of win
          set {sx, sy} to size of win
          return (px & "," & py & "," & sx & "," & sy) as text
        end if
      end repeat
    end repeat
  end tell
  return "not found"
end run
APPLESCRIPT
}

wait_for() { # wait_for <title>
  for _ in $(seq 1 40); do
    [ "$(rect get "$1" 0 0 0 0)" != "not found" ] && return 0
    sleep 0.25
  done
  return 1
}

# A window answers to System Events the moment it exists, and then finishes opening — the app applies its own
# geometry after ours and the corner we set is gone (seen: a desk placed right on one run and 800 px off on the
# next). So a window is placed until a read *after a beat* still finds it there, and said about if it never is.
settle() { # settle <title> <x> <y> <w> <h>
  local got dx dy
  for _ in $(seq 1 12); do
    rect set "$@" >/dev/null
    sleep 0.5
    got=$(rect get "$@")
    case "$got" in
      *,*,*,*)
        dx=$((${got%%,*} - $2)); dx=${dx#-}
        dy=$(($(echo "$got" | cut -d, -f2) - $3)); dy=${dy#-}
        if [ "$dx" -le 10 ] && [ "$dy" -le 10 ]; then return 0; fi
        ;;
    esac
  done
  printf 'could not place "%s" — drag it where you want it\n' "$1" >&2
}

# Running this again replaces the desk instead of stacking a second one on top of it.
pkill -f "node scripts/dev.mjs" 2>/dev/null
pkill -f "scripts/dev-watch.sh" 2>/dev/null
sleep 1

# The editor is brought forward on this repo and otherwise left exactly as you keep it: never moved, never
# resized.
"$code_bin" "$root" >/dev/null 2>&1

open_window "$TUI_TITLE" "$MENU" "$TUI_ROWS" "cd '$root' && exec node scripts/dev.mjs '$repo'"
open_window "$WATCH_TITLE" "$watch_y" "$WATCH_ROWS" "cd '$root' && exec scripts/dev-watch.sh"
wait_for "$TUI_TITLE"
wait_for "$WATCH_TITLE"

settle "$TUI_TITLE" "$x" "$MENU" "$win_w" "$tui_h"
settle "$WATCH_TITLE" "$x" "$watch_y" "$win_w" "$watch_h"

printf 'tui %sx%s cells at %s,%s · watch %sx%s under it · editor untouched — repo %s\n' \
  "$COLS" "$TUI_ROWS" "$x" "$MENU" "$COLS" "$WATCH_ROWS" "$repo"
