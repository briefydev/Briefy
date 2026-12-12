---
name: make-reel
description: Use when the task is to make or change an Instagram Reel, a TikTok, a YouTube Short or any vertical 9:16 social video from footage, with captions, music and an end card. Not for a landscape film (use cut-footage or make-film) or a film made only of titles (use start-film).
---

# Make a Reel

A Reel here is a web page with a timeline, rendered to a video by a tool, like the other films in this pack. The
footage plays in it, the captions and the end card are text on top, and the music is a track under it. Briefy renders
it itself with the check in `.briefy.json` that keeps it, measures it, and keeps it. You write the page; you never
type a result.

## What a Reel must be

Instagram's own specs: 1080 × 1920 (9:16), a constant 30 frames a second, H.264 with 4:2:0 colour, AAC sound at
48 kHz, the file's index at its front, 3 seconds at least. Past 3 minutes it is not shown to new people; most Reels are
15 to 30 seconds.

Instagram draws the name, the caption and the buttons over the frame. Keep every word inside the safe area: 288 to
1248 pixels from the top, 120 to 888 from the left. The first frame is the cover in many places: make it a strong
shot with the hook on it, never black.

## 1. Read the footage and the music, once

The person's files are in `Files/` (or wherever the request says): the clips and the music among them. For each clip:

```sh
ffprobe -v error -show_entries format=duration:stream=codec_type,width,height,r_frame_rate -of compact Files/a.mp4
mkdir -p notes && ffmpeg -v error -y -i Files/a.mp4 -vf "fps=1,scale=180:-2,tile=8x2" -frames:v 1 notes/a-sheet.png
```

Open each sheet: it is the clip, a frame a second. Note its best two to four seconds. For a track, its length, and
where its beats land:

```sh
DO_NOT_TRACK=1 HYPERFRAMES_NO_TELEMETRY=1 HYPERFRAMES_NO_UPDATE_CHECK=1 npx hyperframes audio Files/track.mp3 --json > notes/track-beats.json
```

Keep `notes/` out of git. Do not read a clip a second time. Run the film tool, here and everywhere, with its
tracking off, as above and in the render script: it otherwise asks to reach a tracking service.

## 2. Plan the edit

- The hook in the first 1.5 seconds: the strongest shot, and three to six words on it.
- A new shot every 1.5 to 3 seconds; none held past 4. Cut on the music's beats where they fall near.
- Captions of three to seven words each, big (64 to 96 px), bold, white with a soft shadow, inside the safe area.
- Fonts: only the Mac's own — `font-family: -apple-system, "Helvetica Neue", Arial, sans-serif`. Never link a web
  font, and delete any `<link data-hf-fonts>` the film tool writes into the page: Briefy renders the Reel itself in a
  sandbox with no internet, so a web font never loads in the Reel it keeps, and its words come out in another font.
- The end card: what to do or remember (a name, an offer, "coming soon"), for the last 2 to 3 seconds.
- The music under all of it, its volume about 0.8, faded in over 0.3 s and out over the last second. The footage
  keeps no sound of its own unless the request asks for it.

## 3. The files

Where the project has no `package.json`, `.gitignore`, `hyperframes.json` and `.briefy.json` of this kind yet, write
exactly these at its root.

`package.json` — the render draws the film, then moves its index to the front, as Instagram asks:

```json
{
  "name": "reels",
  "private": true,
  "type": "module",
  "scripts": {
    "prerender": "mkdir -p assets out && cp node_modules/gsap/dist/gsap.min.js assets/gsap.min.js",
    "render": "HYPERFRAMES_RENDER_LOCK=off DO_NOT_TRACK=1 HYPERFRAMES_NO_TELEMETRY=1 HYPERFRAMES_NO_UPDATE_CHECK=1 HYPERFRAMES_SKIP_SKILLS=1 hyperframes render . -o out/render.mp4 --workers 1 --quiet && ffmpeg -v error -y -i out/render.mp4 -c copy -movflags +faststart -use_editlist 0 out/final.mp4"
  },
  "devDependencies": { "gsap": "3.15.0", "hyperframes": "0.9.104" }
}
```

`.gitignore`

```
node_modules/
out/
renders/
notes/
assets/gsap.min.js
.hyperframes/
.transcode-cache/
.thumbnails/
.waveform-cache/
```

`hyperframes.json`

```json
{ "paths": { "blocks": "compositions", "components": "compositions/components", "assets": "assets" }, "media": { "autoProxy": true } }
```

`.briefy.json` — the limits Briefy holds the Reel to: its length less and plus half a second, its size, and sound.

```json
{
  "checks": [
    { "name": "render", "run": "npm run -s render", "minutes": 30,
      "keeps": [{ "file": "out/final.mp4", "seconds": [17.5, 18.5], "width": 1080, "height": 1920, "sound": true }] }
  ]
}
```

**One rule for `.briefy.json`:** a new film gets its own new check — a name the project's checks do not use, a
command that renders that film to its own file, and `keeps` naming that file with its own limits — and Briefy runs it
beside the project's checks, measures what it keeps and offers that film. An existing film's check and its limits are
the owner's: never change them, never loosen them.

So where the project's `.briefy.json` already keeps a Reel and the request is for another film — a 30-second Short
beside it — leave the project's check as it is and add one for the Short: its own name, a `package.json` script that
renders the Short to its own output file, its own `seconds`, and `minutes` no more than the project's longest check
gives (Briefy runs it no longer than that).

```json
{ "name": "render-short", "run": "npm run -s render-short", "minutes": 30,
  "keeps": [{ "file": "out/short.mp4", "seconds": [29.5, 30.5], "width": 1080, "height": 1920, "sound": true }] }
```

Where the request changes the Reel the project already keeps past its limits, say so in your report: those limits
are the owner's to change.

`index.html` — the Reel. Each shot is a `<video>` inside two plain wrappers: the outer one fades, the inner one moves.
Never animate the `<video>` itself, and never give a wrapper a `data-start`. Each shot starts 0.4 s before the last
one ends, and fades in over it: that is the crossfade. `data-media-start` is where in its clip a shot begins. Every
`<audio>` needs an `id`, or it is left out of the mix.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1920" />
    <script src="assets/gsap.min.js"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: 1080px; height: 1920px; overflow: hidden; background: #000; }
      #root { position: relative; width: 100%; height: 100%; font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; color: #fff; }
      .shot, .move { position: absolute; inset: 0; overflow: hidden; }
      .shot video { position: absolute; left: 0; top: 0; width: 1080px; height: 1920px; object-fit: cover; }
      .caption { position: absolute; left: 120px; width: 768px; font-size: 80px; font-weight: 800; line-height: 1.05; letter-spacing: -0.01em; text-shadow: 0 4px 28px rgba(0, 0, 0, 0.6); }
      .high { top: 330px; }
      .low { top: 1010px; }
      #end-shade { position: absolute; inset: 0; background: rgba(0, 0, 0, 0.45); }
      .end { position: absolute; left: 120px; width: 768px; text-align: center; text-shadow: 0 4px 28px rgba(0, 0, 0, 0.6); }
      #end-big { top: 640px; font-size: 104px; font-weight: 800; line-height: 1; }
      #end-small { top: 900px; font-size: 44px; font-weight: 600; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="18" data-width="1080" data-height="1920">
      <div id="shot-1" class="shot" style="z-index: 1"><div class="move">
        <video id="clip-1" class="clip" src="Files/a.mp4" muted playsinline data-start="0" data-duration="3.4" data-media-start="1" data-track-index="0"></video>
      </div></div>
      <div id="shot-2" class="shot" style="z-index: 2"><div class="move">
        <video id="clip-2" class="clip" src="Files/b.mp4" muted playsinline data-start="3" data-duration="3.4" data-media-start="2" data-track-index="1"></video>
      </div></div>
      <div id="shot-3" class="shot" style="z-index: 3"><div class="move">
        <video id="clip-3" class="clip" src="Files/c.mp4" muted playsinline data-start="6" data-duration="3.4" data-media-start="0" data-track-index="2"></video>
      </div></div>
      <div id="shot-4" class="shot" style="z-index: 4"><div class="move">
        <video id="clip-4" class="clip" src="Files/d.mp4" muted playsinline data-start="9" data-duration="3.4" data-media-start="1" data-track-index="3"></video>
      </div></div>
      <div id="shot-5" class="shot" style="z-index: 5"><div class="move">
        <video id="clip-5" class="clip" src="Files/e.mp4" muted playsinline data-start="12" data-duration="3.4" data-media-start="0" data-track-index="4"></video>
      </div></div>
      <div id="shot-6" class="shot" style="z-index: 6"><div class="move">
        <video id="clip-6" class="clip" src="Files/f.mp4" muted playsinline data-start="15" data-duration="3" data-media-start="3" data-track-index="5"></video>
      </div></div>
      <h1 id="cap-1" class="clip caption high" data-start="0" data-duration="3" data-track-index="10" style="z-index: 20">The hook, in a few words</h1>
      <p id="cap-2" class="clip caption low" data-start="3.2" data-duration="2.8" data-track-index="11" style="z-index: 20">What this shot shows</p>
      <p id="cap-3" class="clip caption low" data-start="6.2" data-duration="2.8" data-track-index="12" style="z-index: 20">The next thing to know</p>
      <p id="cap-4" class="clip caption low" data-start="9.2" data-duration="2.8" data-track-index="13" style="z-index: 20">One more reason</p>
      <p id="cap-5" class="clip caption low" data-start="12.2" data-duration="2.8" data-track-index="14" style="z-index: 20">The payoff</p>
      <div id="end-shade" class="clip" data-start="15.4" data-duration="2.6" data-track-index="15" style="z-index: 19"></div>
      <h1 id="end-big" class="clip end" data-start="15.4" data-duration="2.6" data-track-index="16" style="z-index: 21">The ask</h1>
      <p id="end-small" class="clip end" data-start="15.7" data-duration="2.3" data-track-index="17" style="z-index: 21">@name · the date</p>
      <audio id="music" src="Files/track.mp3" data-start="0" data-duration="18" data-media-start="0" data-volume="0.8" data-fade-in="0.3" data-fade-out="1" data-track-index="30"></audio>
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      const starts = [0, 3, 6, 9, 12, 15];
      starts.forEach((at, i) => {
        // Each shot after the first fades in over the one before; every shot pushes in slowly while it shows.
        if (i > 0) tl.fromTo(`#shot-${i + 1}`, { opacity: 0 }, { opacity: 1, duration: 0.4, ease: "power2.out" }, at);
        tl.fromTo(`#shot-${i + 1} .move`, { scale: 1 }, { scale: 1.07, duration: 3.4, ease: "none" }, at);
      });
      ["#cap-1", "#cap-2", "#cap-3", "#cap-4", "#cap-5"].forEach((cap, i) => {
        const at = i === 0 ? 0.15 : starts[i] + 0.35;
        tl.fromTo(cap, { opacity: 0, y: 36 }, { opacity: 1, y: 0, duration: 0.35, ease: "power3.out" }, at);
      });
      tl.fromTo("#end-shade", { opacity: 0 }, { opacity: 1, duration: 0.4 }, 15.4);
      tl.fromTo("#end-big", { opacity: 0, scale: 0.85 }, { opacity: 1, scale: 1, duration: 0.45, ease: "back.out(1.6)" }, 15.45);
      tl.fromTo("#end-small", { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.35, ease: "power3.out" }, 15.75);
      window.__timelines["main"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>
```

Change the clips, their `data-media-start`, the words, the timings and the length to fit the request and the
footage. The film's length is the root's `data-duration`: keep it, the music's `data-duration` and the last shot's end
together, inside the `seconds` of the check that keeps this film. Set those `seconds` only in a check you add for a
new film; an existing film's are the owner's. A shot that runs past its clip's end freezes on its last frame: choose
`data-media-start` so each shot, crossfade included, fits inside its clip.

## 4. Render, look, commit

1. `npm install` (commit `package-lock.json`), then `npm run -s render`.
2. Measure it, the way Briefy will, and look at it:

   ```sh
   ffprobe -v error -show_entries format=duration:stream=codec_type,width,height,r_frame_rate -of compact out/final.mp4
   ffmpeg -v error -y -i out/final.mp4 -vf "fps=1,scale=180:-2,tile=6x3" -frames:v 1 notes/reel-sheet.png
   ```

   Open the sheet: every caption inside the safe area, no black frame, the end card readable.
3. Commit the page, the project files, and the footage and music the Reel uses: the check renders from what is
   committed. Never commit `out/` or `notes/`.

## If something will not run

- `npm install` or the render is declined to you: do not reword the command. Commit the files and say so in your
  report. Briefy runs the render itself.
- The render says its browser is missing: say so in your report. The owner installs it once with
  `npx hyperframes browser ensure`.
- A caption runs off the safe area or two captions overlap: shorten the words, never shrink them below 64 px.

## When not to use this

The video is landscape (16:9) for YouTube or a website: use `cut-footage`. There is no footage and the Reel is only
text and motion: use `start-film` with a 1080 × 1920 root.
