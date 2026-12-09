---
name: start-film
description: Use when a repo has no film project yet and the task is to set one up, or to make a first film, a title, an intro or an animation from nothing. Not when the repo already has an index.html film and a render check; use make-film then.
---

# Set up a film project

A film here is a web page with a timeline, rendered to a video by a tool. Write exactly these files at the repo's
root, then install and render once. Keep every name as written: Briefy's check reads them.

## Files

`package.json`

```json
{
  "name": "film",
  "private": true,
  "type": "module",
  "scripts": {
    "prerender": "mkdir -p assets out && cp node_modules/gsap/dist/gsap.min.js assets/gsap.min.js",
    "render": "HYPERFRAMES_RENDER_LOCK=off DO_NOT_TRACK=1 HYPERFRAMES_NO_TELEMETRY=1 HYPERFRAMES_NO_UPDATE_CHECK=1 HYPERFRAMES_SKIP_SKILLS=1 hyperframes render . -o out/final.mp4 --quality draft --workers 1 --quiet"
  },
  "devDependencies": { "gsap": "3.15.0", "hyperframes": "0.9.104" }
}
```

`.gitignore`

```
node_modules/
out/
renders/
assets/gsap.min.js
.hyperframes/
```

`hyperframes.json`

```json
{ "paths": { "blocks": "compositions", "components": "compositions/components", "assets": "assets" }, "media": { "autoProxy": true } }
```

`.briefy.json` — the limits Briefy holds the film to. Set `seconds` to the asked length less and plus half a
second, and `width`, `height` and `sound` to what was asked (1920 by 1080 and no sound where nothing was said).

```json
{
  "packs": ["video"],
  "checks": [
    { "name": "render", "run": "npm run -s render", "minutes": 20,
      "keeps": [{ "file": "out/final.mp4", "seconds": [5.5, 6.5], "width": 1920, "height": 1080, "sound": false }] }
  ]
}
```

`index.html` — the film. One root element carries the length and size; every element that shows has the class
`clip` and its own start and length in seconds; one paused GSAP timeline, registered under the root's id, moves
things. The script is local (`assets/gsap.min.js`); never load one from the network: the render has none.
Every clip is placed by its own `top` (and `left` where it is not centred): the renderer lays clips over one
another, so two with no place of their own land on the same spot. Leave room between them: a line of text is
about 1.2 times its font size high.

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1920, height=1080" />
    <script src="assets/gsap.min.js"></script>
    <style>
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: 1920px; height: 1080px; overflow: hidden; background: #0b1f3a; }
      #root { position: relative; width: 100%; height: 100%; font-family: sans-serif; color: #ffffff; }
      .clip { position: absolute; left: 0; width: 100%; text-align: center; }
      #title { top: 410px; font-size: 96px; font-weight: 700; letter-spacing: -0.02em; }
      #subtitle { top: 560px; font-size: 40px; font-weight: 400; opacity: 0.85; }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="6" data-width="1920" data-height="1080">
      <h1 id="title" class="clip" data-start="0" data-duration="6" data-track-index="0">Title</h1>
      <p id="subtitle" class="clip" data-start="0" data-duration="6" data-track-index="1">Subtitle</p>
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      tl.fromTo("#title", { opacity: 0, y: 60 }, { opacity: 1, y: 0, duration: 0.8, ease: "power3.out" }, 0.3);
      tl.fromTo("#subtitle", { opacity: 0 }, { opacity: 0.85, duration: 0.6, ease: "power2.out" }, 1.2);
      tl.to("#root", { opacity: 0, duration: 0.5, ease: "power2.in" }, 5.5);
      window.__timelines["main"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>
```

## Then

1. `npm install` — it writes `package-lock.json`; commit that file.
2. Change the film to what was asked: the words, the colours, the length (`data-duration` on the root and on each
   clip, the timeline's last moves, and `seconds` in `.briefy.json` together), the moves.
3. `npm run -s render`, then measure `out/final.mp4` as `make-film` says.
4. Commit everything but what `.gitignore` names.

## If something will not run

- `npm install` or the render is declined to you: do not reword the command. Commit the files and say so in your
  report. Briefy runs the render itself.
- The render says its browser is missing: say so in your report. The owner installs it once with
  `npx hyperframes browser ensure`.

## When not to use this

The repo already has a film and a render check: use `make-film`. The task is to cut footage that already exists:
use `cut-footage`.
