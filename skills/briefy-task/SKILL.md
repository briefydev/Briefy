---
name: briefy-task
description: Delegate an authorized coding task to Briefy and follow the original request through its result. Use when the user asks to give work to Briefy or an active workflow explicitly calls for Briefy delegation. NOT for ordinary edits, code questions or automatic delegation based on task size. Chain with briefy-browser only when the requested outcome needs browser verification.
---

# Delegate a task to Briefy

Use the installed CLI's help to verify its interface. If `briefy` is unavailable, report that fact and refer
to `skills/INSTALL_FOR_AGENTS.md`; do not install it without authorization.

Submit the user's task once, with a stable request identifier you retain for recovery:

```sh
briefy say "<the requested outcome and acceptance criteria>" --task --request-id "<stable-request-id>" --wait --timeout 60 --json
```

Keep the user's scope and selected model. Do not promise a particular tester, reviewer or second provider;
execution depends on the installed configuration. A wait timeout bounds this shell call, not the running task's budget.

## Continue the same request

- `status: "done"`: inspect the reported result and available verification evidence. Report the branch and
  revision where supplied, what is verified and what remains. Do not infer merge, deployment or live success.
- `status: "asked"`: the original task is waiting on a card. For a question, supply known facts through that
  existing card when authorized, or ask the user for the missing fact. For permission or plan approval, show
  what is requested and direct the user to that card in Briefy or on their phone. Never invent their approval.
  Do not submit the task again with the answer appended. Do not send a bare approval word that could target
  the wrong card.
- `status: "failed"`: report the actual reason and remaining work. Do not repeat the same submission.
- Exit `124`: the wait expired; the task may still be running. Exit `69`: the daemon was unreachable;
  submission may be uncertain. Recover the original request before considering another submission.
- Exit `75` while waiting means interrupted work can be resumed in Briefy with `/resume`; it is not new work.
  Check the request and task first, and keep the same budget when resuming.

To recover the submission record without filing work again:

```sh
briefy say --request-id "<stable-request-id>" --json
```

This returns the request's phase, answer and filed task references. `phase: "answered"` means the submission
was answered, not that its task finished. `phase: "taken"` (exit `75`) means the submission is still being
answered. Follow the existing task in Briefy, or through the installed MCP `wait`/`board` tools when available.
Do not use rapid polling or a fresh request identifier to work around a stalled task.

Keep internal identifiers for continuation; explain progress to the user with the work's title. Bound waiting
and repairs by the active task policy, report stalled progress and total usage when available, and distinguish
unknown usage from zero. A plain reply with no filed task is only a reply, not completion of delegated work.
