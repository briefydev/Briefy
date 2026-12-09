---
name: build-deck
description: Use when the task is to make or change a presentation, a slide deck, slides, a pitch deck or a talk. Not for a film or an animation, and not for a document meant to be read page by page.
---

# Build a presentation

The deck is one web page, a slide to a section, built into a PDF with one page a slide. The build opens it in a
browser with no window and fails where a slide's content runs past its edge or holds too many words. Briefy runs
it as the repo's check, keeps the PDF, counts its pages and draws them on one sheet for whoever reviews it. The
same page opens in any browser as the deck to present from: one slide fills the screen, and scrolling moves on.

## Files

Write each file below yourself, line for line. This skill's folder holds no file to copy, and a command that names a
folder outside the repo is declined to you and stops the work while it waits.

`deck/deck.html` — the slides are yours. Keep `.slide` at 1920 by 1080, and keep the `@page` line.

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Deck</title>
<style>
  :root { --ink: #101828; --soft: #475467; --paper: #ffffff; --brand: #1b66ff; --tint: #eef4ff; }
  * { box-sizing: border-box; }
  html { scroll-snap-type: y mandatory; }
  body { margin: 0; font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; color: var(--ink); background: #0b1220; }
  .slide { width: 1920px; height: 1080px; padding: 110px 130px; background: var(--paper); position: relative; overflow: hidden; display: flex; flex-direction: column; justify-content: center; scroll-snap-align: start; break-after: page; }
  .slide.title { background: var(--ink); color: #fff; }
  .slide.title p { color: #c9d2e3; }
  h1 { font-size: 112px; line-height: 1.04; margin: 0 0 36px; letter-spacing: -0.02em; }
  h2 { font-size: 72px; line-height: 1.1; margin: 0 0 44px; letter-spacing: -0.01em; }
  p, li { font-size: 40px; line-height: 1.35; color: var(--soft); margin: 0 0 22px; }
  ul { margin: 0; padding-left: 1.1em; }
  .big { font-size: 260px; font-weight: 800; color: var(--brand); line-height: 1; margin: 0 0 20px; }
  .cols { display: grid; grid-template-columns: 1fr 1fr; gap: 80px; align-items: center; }
  .card { background: var(--tint); border-radius: 28px; padding: 56px; }
  .foot { position: absolute; left: 130px; bottom: 56px; font-size: 24px; color: var(--soft); }
  @page { size: 1920px 1080px; margin: 0; }
</style>
</head>
<body>
  <section class="slide title"><h1>The one thing to remember</h1><p>Who is speaking, and when.</p></section>
  <section class="slide"><p class="big">3×</p><h2>what that number means, in a few words</h2><div class="foot">Where the number comes from</div></section>
  <section class="slide"><div class="cols"><div><h2>A claim, not a topic</h2><ul><li>One reason</li><li>A second</li><li>A third</li></ul></div><div class="card"><p>The proof, the picture or the example goes here.</p></div></div></section>
</body>
</html>
```

`deck/build.mjs` — leave as it is.

```js
// Builds deck/deck.html into out/deck.pdf, one page a slide, and fails where a slide runs past its edge or says too much.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const SIZE = { width: 1920, height: 1080 };
const WORDS = 60;
// The browser the film tool keeps, by its path. Inside Briefy's sandbox a browser cannot start its helper
// processes, so there it runs as one process.
const env = { ...process.env, DO_NOT_TRACK: '1', HYPERFRAMES_NO_TELEMETRY: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1' };
const executablePath = execFileSync('node_modules/.bin/hyperframes', ['browser', 'path'], { encoding: 'utf8', env }).trim().split('\n').pop();
const browser = await chromium.launch({ executablePath, args: process.env.BRIEFY_JAILED ? ['--single-process'] : [] });
const page = await browser.newPage({ viewport: SIZE });
await page.goto(pathToFileURL('deck/deck.html').href);
const faults = await page.evaluate(({ width, height, most }) => [...document.querySelectorAll('.slide')].flatMap((slide, i) => {
  const box = slide.getBoundingClientRect();
  const past = [...slide.querySelectorAll('*')].find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.right > box.right + 1 || r.bottom > box.bottom + 1 || r.left < box.left - 1 || r.top < box.top - 1); });
  const words = slide.innerText.trim().split(/\s+/).filter(Boolean).length;
  return [
    ...(Math.round(box.width) !== width || Math.round(box.height) !== height ? [`slide ${i + 1} is ${Math.round(box.width)}×${Math.round(box.height)}, not ${width}×${height}`] : []),
    ...(past === undefined ? [] : [`slide ${i + 1}: "${(past.innerText ?? '').trim().slice(0, 40)}" runs past the slide's edge`]),
    ...(words > most ? [`slide ${i + 1} has ${words} words; a slide holds ${most} at most`] : []),
  ];
}), { ...SIZE, most: WORDS });
const slides = await page.locator('.slide').count();
if (slides === 0) faults.push('the deck has no slide: a slide is <section class="slide">');
if (faults.length > 0) { console.error(faults.join('\n')); await browser.close(); process.exit(1); }
mkdirSync('out', { recursive: true });
await page.pdf({ path: 'out/deck.pdf', width: `${SIZE.width}px`, height: `${SIZE.height}px`, printBackground: true });
await browser.close();
console.log(`out/deck.pdf: ${slides} slides`);
```

`package.json` — add the script and the two dependencies, at exactly these versions: one drives the browser, the
other keeps the browser itself.

```json
{
  "name": "deck",
  "private": true,
  "type": "module",
  "scripts": { "deck": "node deck/build.mjs" },
  "devDependencies": { "hyperframes": "0.9.104", "playwright": "1.63.0" }
}
```

`.gitignore` — add `node_modules/` and `out/`.

`.briefy.json` — add the check, once. `pages` is the span the deck may stay in as it changes: from two slides fewer
than it has now to four more (`[4, 10]` for a deck of six).

```json
{ "name": "deck", "run": "npm run -s deck", "minutes": 10,
  "covers": ["deck/**", "package.json", "package-lock.json"],
  "keeps": [{ "file": "out/deck.pdf", "pages": [4, 10] }] }
```

A later task is held to this check as the branch it lands on has it: changing the check in a task does not change
what that task must meet. So declare only what stays true as the work changes. Where a request takes the deck
outside its span, change the span and say so first in your report: Briefy will ask the owner.

## Then

1. Write the slides from what was asked. Decide first the one thing the audience should remember, and say it on
   the first slide and the last.
2. One idea a slide. Its heading is the claim itself ("Churn halved in six months"), not a topic ("Churn"). Under
   it goes the proof: one number shown big, one picture, one chart, or three short points at most.
3. A number is drawn, not listed: a chart is plain SVG in the slide, with its axis named and its source in `.foot`.
   Use only numbers the request gives or the repo holds. Never invent one; where one is missing, say so in your
   report.
4. Keep the look to the variables at the top: two colours and one accent. Text stays at the sizes given; a slide
   that needs smaller text holds too much, so split it.
5. `npm install` (commit `package-lock.json`), then `npm run -s deck`. It prints the number of slides: say it in
   your report.
6. Commit everything but what `.gitignore` names.

## If the build fails

- `slide N: "…" runs past the slide's edge` or `slide N has … words`: the slide holds too much. Cut words or
  split it in two. Do not shrink the text and do not raise the limit.
- The build says a browser is missing: say so in your report. The owner installs it once with
  `npx hyperframes browser ensure`.
- `npm install` or the build is declined to you: do not reword the command. Commit the files and say so in your
  report. Briefy runs the build itself.

## When not to use this

The deck must be a PowerPoint file people will edit: say so in your report; this builds a PDF and a web page.
The slides need pictures from the web or a font that is not on the machine: say so; the build has no network.
