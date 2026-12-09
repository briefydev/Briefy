---
name: cut-footage
description: Use when the task is to cut, trim, reorder or join existing video clips into one film, with or without captions. Not for a film made only of titles and animation; use start-film or make-film then.
---

# Cut footage into a film

You cannot watch the footage. You read it: what is said and when, and where the picture changes. Then you write a
cut list, and one command builds the film from it. The cut list is the film's source; commit it.

## 1. Read the footage, once

For each clip, in `footage/`:

```sh
ffprobe -v error -show_entries format=duration:stream=codec_type,width,height,r_frame_rate -of compact footage/a.mp4
ffmpeg -v error -i footage/a.mp4 -vf "fps=1,scale=320:-2,tile=6x4" -frames:v 1 notes/a-sheet.png
```

The second makes one picture of the clip, a frame a second, six to a row: open it and you see the clip. Where
people speak, also get the words with their times, if a transcriber is installed:

```sh
whisper-cli -m "$WHISPER_MODEL" -f footage/a.wav -oj -of notes/a
```

Do this once per clip and keep the results in `notes/` (not committed). Do not read a clip a second time.

## 2. Write the cut list

`cuts.txt`, one line a piece of the film, in the order it plays: the clip, where the piece starts in that clip,
and how long it lasts, in seconds.

```
footage/a.mp4 2.0 3.5
footage/b.mp4 0.0 4.0
footage/a.mp4 9.2 2.5
```

Cut speech at the gap between words, never inside one. Change the shot often: a film cut slower than a person
would cut it is the fault people name most, and a faster one is not held against it.

## 3. Build it

`cut.sh`, at the repo's root, builds `out/final.mp4` from `cuts.txt`. Write it once, exactly so, and commit it:

```sh
#!/bin/sh
# Builds out/final.mp4 from cuts.txt: each line is `clip start length`. Every piece is cut to the frame and encoded
# the same way — size, rate and colour — then the pieces are joined, so the film is one even stream.
set -eu
mkdir -p out out/parts
rm -f out/parts/*.mp4 out/parts/list.txt
n=0
while read -r clip start length; do
  [ -n "$clip" ] || continue
  n=$((n + 1))
  part=$(printf 'out/parts/%03d.mp4' "$n")
  ffmpeg -v error -y -ss "$start" -t "$length" -i "$clip" -vf "scale=1920:1080:force_original_aspect_ratio=decrease:out_color_matrix=bt709:out_range=tv,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=30,setsar=1,format=yuv420p" -an -c:v libx264 -crf 20 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv "$part"
  printf "file '%s'\n" "$(basename "$part")" >> out/parts/list.txt
done < cuts.txt
ffmpeg -v error -y -f concat -safe 0 -i out/parts/list.txt -c copy -movflags +faststart out/final.mp4
```

This one builds a film with no sound. Where the film keeps its sound, drop `-an`, add `-c:a aac -af
"afade=t=in:d=0.03,afade=t=out:st=$(echo "$length - 0.03" | bc):d=0.03"` to each piece, and set `"sound": true`.

The repo's check runs it: in `.briefy.json`, `"run": "sh cut.sh"` with `"keeps"` naming `out/final.mp4` and what it
is declared to be. The film's length is the sum of the third column: keep it inside `seconds`.

## 4. Check your cut, then commit

```sh
sh cut.sh
ffprobe -v error -show_entries format=duration:stream=codec_type,width,height -of compact out/final.mp4
ffmpeg -v error -i out/final.mp4 -vf "fps=1,scale=320:-2,tile=6x4" -frames:v 1 notes/cut-sheet.png
```

Open `notes/cut-sheet.png`: each piece should start and end where you meant. Commit `cuts.txt`, `cut.sh` and
`.briefy.json`; never `out/` or `notes/`.

## When not to use this

There is no footage to cut. Or the task only changes words or animation over a film that is already cut.
