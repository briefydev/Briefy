---
name: make-film
description: Use when the task makes or changes a film, a title, an animation or on-screen text in a project whose .briefy.json has a check that keeps a video (for example "keeps": ["out/final.mp4"]). Not for work that only changes code, tests or docs.
---

# Make or change a film

A film here is built from source files, like a program. You change the source. Briefy renders it itself with the
check in `.briefy.json` that keeps it, measures the result, and keeps it. Your word that it rendered is never read.

**One rule for `.briefy.json`:** a new film gets its own new check — a name the project's checks do not use, a
command that renders that film to its own file, and `keeps` naming that file with its own limits — and Briefy runs it
beside the project's checks, measures what it keeps and offers that film. An existing film's check and its limits are
the owner's: never change them, never loosen them.

## What to do

1. Read `.briefy.json`. The check that has `keeps` names the film (`file`) and what it is declared to be: its length
   in `seconds` as `[least, most]`, its `width`, its `height`, and whether it has `sound`. Those are the limits your
   film must meet. Do not edit that check to move them: the limits Briefy holds the film to are read from the branch
   the work lands on, not from your edit. Where the request is for another film beside it, add that film's own check
   instead, as the rule above says, and leave this one as it is.
2. Change the film's source (the HTML page and its timeline, the cut list, the text) so the film is what was asked.
3. Render it once yourself with the same command the check runs, where that command runs for you. Then measure
   what came out, the way Briefy will:

   ```sh
   ffprobe -v error -show_entries format=duration:stream=codec_type,width,height -of compact out/final.mp4
   ```

   `format|duration=` is its length in seconds; the `video` stream gives its width and height; an `audio` stream
   means it has sound. A render that did not finish, or a film outside the declared limits, will be refused. If the
   render command is declined to you, do not reword it: commit the source and say in your report that you did not
   render it. Briefy renders it itself either way.
4. Commit the source. Never commit the rendered file: it is ignored by Git on purpose.

## What will be refused, in Briefy's own words

- `it made no out/final.mp4` — the check passed and the file is not there.
- `is 10.0 s, where it is declared 2.5 to 3.5 s` — a measure outside its declaration.
- `is a link; only a plain file is kept` — write the file itself.

## When not to use this

If the task does not change what the film shows or sounds like, do the work the plain way and leave the film alone.
If the request needs the film the project already declares longer or differently sized than its declaration allows,
say so in your report: that limit is the owner's to change.
