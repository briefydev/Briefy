---
name: record-demo
description: Use when the task is to record, film or screen-record a web app or page being used (a product demo, a walkthrough, a how-to), or to change what such a recording shows. Not for a film made of titles or of existing clips.
---

# Record a demo of a web app

The demo is a script: it opens the app in a browser with no window, does the steps a person would, and films the
page. Briefy runs it as the repo's check and keeps the film, and it runs again whenever the app changes, so the
film never shows an old screen. You write the steps; you do not record anything by hand.

## Files

Write each file below yourself, line for line. This skill's folder holds no file to copy, and a command that names a
folder outside the repo is declined to you and stops the work while it waits.

`demo/record.mjs` — only `steps` is yours to change. Each step is one thing a person does; the film waits a moment
after each so it can be seen.

```js
// Films a walk through the app into out/demo.mp4. The walk is `steps`: change that list, not the rest.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const SIZE = { width: 1280, height: 720 };
const APP = pathToFileURL('app/index.html').href;

const steps = [
  (page) => page.goto(APP),
  (page) => page.getByLabel('Your name').pressSequentially('Ada', { delay: 120 }),
  (page) => page.getByRole('button', { name: 'Say hello' }).click(),
];

// A dot that follows the pointer and a ring where it clicks: a browser with no window draws no pointer of its own.
const POINTER = () => {
  const dot = document.createElement('div');
  dot.style.cssText = 'position:fixed;z-index:2147483647;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(20,20,20,.75);border:2px solid #fff;pointer-events:none;left:-40px;top:-40px;transition:left .25s ease,top .25s ease';
  const place = () => (document.body ?? document.documentElement).appendChild(dot);
  document.addEventListener('DOMContentLoaded', place);
  document.addEventListener('mousemove', (e) => { dot.style.left = `${e.clientX}px`; dot.style.top = `${e.clientY}px`; }, true);
  document.addEventListener('mousedown', (e) => {
    const ring = document.createElement('div');
    ring.style.cssText = `position:fixed;z-index:2147483646;left:${e.clientX}px;top:${e.clientY}px;width:10px;height:10px;margin:-5px 0 0 -5px;border-radius:50%;border:3px solid rgba(20,120,255,.9);pointer-events:none;transition:all .45s ease-out`;
    document.body.appendChild(ring);
    requestAnimationFrame(() => { ring.style.width = ring.style.height = '70px'; ring.style.margin = '-35px 0 0 -35px'; ring.style.opacity = '0'; });
    setTimeout(() => ring.remove(), 500);
  }, true);
};

rmSync('out/raw', { recursive: true, force: true });
mkdirSync('out/raw', { recursive: true });
// The browser the film tool keeps (`hyperframes browser ensure`), by its path. Inside Briefy's sandbox a browser cannot
// start its helper processes, so there it runs as one process.
const executablePath = execFileSync('node_modules/.bin/hyperframes', ['browser', 'path'], { encoding: 'utf8', env: { ...process.env, DO_NOT_TRACK: '1', HYPERFRAMES_NO_TELEMETRY: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1' } }).trim().split('\n').pop();
const browser = await chromium.launch({ executablePath, args: process.env.BRIEFY_JAILED ? ['--single-process'] : [] });
const context = await browser.newContext({ viewport: SIZE, recordVideo: { dir: 'out/raw', size: SIZE } });
await context.addInitScript(POINTER);
const page = await context.newPage();
for (const step of steps) {
  await step(page);
  await page.waitForTimeout(800);
}
await page.waitForTimeout(700);
await context.close();
await browser.close();
const [raw] = readdirSync('out/raw');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', `out/raw/${raw}`, '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-movflags', '+faststart', 'out/demo.mp4']);
rmSync('out/raw', { recursive: true, force: true });
```

`package.json` — add the script and the two dependencies, at exactly these versions: one drives the browser, the
other keeps the browser itself.

```json
{
  "name": "demo",
  "private": true,
  "type": "module",
  "scripts": { "demo": "node demo/record.mjs" },
  "devDependencies": { "hyperframes": "0.9.104", "playwright": "1.63.0" }
}
```

`.gitignore` — add `node_modules/` and `out/`.

`.briefy.json` — add the check. `covers` names what the film shows: when a task changes any of it, Briefy films
the demo again; when it changes none of it, the film stands.

```json
{ "name": "demo", "run": "npm run -s demo", "minutes": 10,
  "covers": ["app/**", "demo/**", "package.json", "package-lock.json"],
  "keeps": [{ "file": "out/demo.mp4", "width": 1280, "height": 720, "sound": false }] }
```

## Then

1. Set `APP` to the page to open and `covers` to the app's own files, if they are not under `app/`.
2. Write `steps` from what was asked. Find a control by what a person reads: its label (`getByLabel`), its role
   and name (`getByRole('button', { name: … })`), its text (`getByText`). Never by a class or an id.
3. `npm install` (commit `package-lock.json`), then `npm run -s demo`, then measure the film:
   `ffprobe -v error -show_entries format=duration:stream=codec_type,width,height -of compact out/demo.mp4`
4. Commit everything but what `.gitignore` names.

## If something will not run

- A step fails because the control is not found: the app's words changed, or the step names the wrong one. Read
  the page's file and fix the step. Do not add a wait to get past it.
- `npm install` or the demo is declined to you: do not reword the command. Commit the files and say so in your
  report. Briefy runs the demo itself.
- The run says a browser or its recorder is missing: say so in your report. The owner installs them once with
  `npx hyperframes browser ensure` and `briefy setup browser`.

## When not to use this

The page needs a server, a login or the network to show anything: say so in your report; this films a page that
opens from its files. The film is titles or animation: use `start-film`. It is made of existing clips: use
`cut-footage`.
