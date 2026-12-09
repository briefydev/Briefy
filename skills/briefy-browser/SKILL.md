---
name: briefy-browser
description: Have Briefy do, check or read something in the user's own browser — signed in as they are — from the tool you are in. Use when the user wants a page read, a web app driven to a goal, or a claim about a page checked. NOT for fetching a public URL you can curl, or for anything that needs a password Briefy does not have (tell the user `/login <site>` first). Chain after briefy-task to check a change in the running app.
---

# Briefy: the browser

Briefy reaches the web through the user's own browser — their logins, their tabs — or a browser of its own
when nothing is paired. From a shell, three lines:

    briefy say "in the browser, read https://example.com/docs/setup" --json
    briefy say "in the browser, on https://app.example.com: log in and open billing" --wait --json
    briefy say "in the browser, check that https://app.example.com/pricing lists three plans" --wait --json

## Use when

- The user wants a page's words: docs, a dashboard, an issue, a page behind their login.
- The user wants a goal reached on a site: "add a card", "export the report", "change the theme".
- The user wants a claim about a page checked, and the answer is holds / does not, with why.

## NOT for

- A public URL you can fetch yourself: fetch it.
- A site where Briefy has no login yet: tell the user to run `/login <site>` in the Briefy room, once.
  The password never reaches you or any model; Briefy types it.
- Money: a step that pays is a card the user answers, never you.

## How

1. Say where to start — a URL — and what, in one line. Briefy plans the steps itself.
   When an agent uses Briefy's `say` tool, pass the returned `task` to `wait`. It can be a goal such as
   `g12`. If the status is `working`, wait again on that same ID. A finished browser answer is in `text`.
2. Read the JSON: `text` is the one line Briefy answers with (`done: …`, `not done: …`, `holds: …`), and a
   read comes back as the page's lines. `status: "asked"` (exit 1) stopped on a card: for `kind:
   "question"`, ask the user and say the line again with the answer; a `"permission"` or `"plan"` card is
   the user's to answer in Briefy.
3. Say the answer to the user in one line. Never show steps, refs (`e7`), or selectors.

## Rules for you

- Do not guess what a page says — not from an earlier turn either. Ask Briefy to read it again.
- A goal that needs the user's word (a payment, a deletion) stops on a permission card: relay its words,
  and tell the user to answer it in Briefy (the room, or their phone). Never answer it yourself, and never
  say the line again with a yes in it.
- Exit codes: `0` done · `1` failed, or a card · `2` usage · `69` no daemon to reach · `75` paused by a daemon
  restart (`/resume` in Briefy carries it on) · `124` `--timeout` ran out.
- Where Briefy ran matters: a line that ends `in Briefy's own browser — not your logins` ran signed in to
  nothing. Say so if the user expected their account.
