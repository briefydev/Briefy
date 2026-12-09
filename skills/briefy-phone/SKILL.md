---
name: briefy-phone
description: Have Briefy drive an app on the user's booted iPhone simulator or Android emulator — reach a goal, check a claim, read the screen — from the tool you are in. Use when the user wants a mobile app tested or driven and a simulator or emulator is up. NOT for building the app, for a device that is not booted, or for a real phone. Chain after briefy-task to check a mobile change on the device.
---

# Briefy: the phone

Briefy's other hands: an app on the booted iPhone simulator or Android emulator, driven the way a person
taps. From a shell:

    briefy say "on the phone, in com.example.app: sign in and open Settings" --wait --json
    briefy say "on the phone, check that the Home tab shows three cards" --wait --json
    briefy say "on the phone, read the screen" --json

## Use when

- A simulator or emulator is booted (`briefy doctor` says which) and the app is installed on it.
- The user wants a flow driven, a screen read, or a claim about the app checked.

## NOT for

- Building or installing the app: that is the task's job (briefy-task), or the user's.
- A device that is not booted: say so; do not boot one.
- A real phone: Briefy drives simulators and emulators only.

## How

1. Name the app by its bundle id or package when you know it; leave it out for the app in front.
2. Say the goal or the claim in one line. Read `text` back: `done: …`, `not done: …`, `holds: …`, or the
   screen's lines for a read.
3. `status: "asked"` (exit 1) — the goal stopped on a card. `kind: "question"`: ask the user and say the
   line again with the answer. `kind: "permission"` or `"plan"`: the user answers it in Briefy (the room, or
   their phone) — tell them what it asks, and never answer it yourself.

## Rules for you

- One line, one shot: `--wait` blocks until the goal ends. No polling, no narration.
- Say the answer to the user in one line; never the taps, the refs, or the device id.
- Exit codes: `0` done · `1` failed, or a card · `2` usage · `69` no daemon to reach · `75` paused by a daemon
  restart (`/resume` in Briefy carries it on) · `124` `--timeout` ran out.
