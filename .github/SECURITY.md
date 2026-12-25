# Security

Briefy runs coding agents on your machine, holds the keys you give it, and can reach your phone through a relay.
A hole in any of that matters, so please report one privately.

## Reporting a vulnerability

Use GitHub's private reporting: the repository's **Security** tab → **Report a vulnerability**. Never open a public
issue, discussion or pull request for one. Say what it lets someone do, how to reproduce it, and the Briefy version
(`briefy --version`).

You will hear back on the report itself. A fix ships in a release; the advisory is published once the release is out.

## In scope

- The daemon, the client and the CLI (`src/`), and the release and install path (`scripts/install.sh`, signed
  `latest.json`).
- The sandbox ("jail") that holds the commands of all work but the user's own, what decides whose work it is
  ([the table](../docs/guide.md#what-runs-with-no-sandbox-and-why)), and the permission cards that ask you first.
- How keys and logins are kept: sealed in Briefy's store, masked to the agents, never written to a worktree.
- The relay (`src/harness/relay-worker.ts`, `relay/`): pairing, the sealed boxes (`src/core/seal.ts`), and passes.
- The browser extension (`extension/`).

## Not in scope

- A problem in an agent CLI Briefy runs: report it to that CLI's vendor.
- Anything that needs someone who already controls your user account on your machine.
