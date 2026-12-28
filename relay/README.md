# The relay

The daemon never listens for a phone; it dials a relay and holds one WebSocket to it. This directory deploys that
relay to Cloudflare Workers — one Durable Object per daemon, its socket hibernating between messages, so a Mac
that sits idle costs nothing — with `wrangler` (not a dependency of Briefy; install it where you deploy from). The
same code runs on this machine with `briefy relay`, for a phone on the LAN.

```
cd relay
npx wrangler deploy
```

Then, on the Mac: `briefy pair https://briefy-relay.<you>.workers.dev` (plain `briefy pair` uses the relay Briefy
hosts). It makes this Mac's id and keys once and shows the QR the phone scans. The relay's address and the
id are in `~/.briefy/config.json`; the bearer, the phone's key and the seal key are kept sealed in Briefy's store
(`src/core/sealed-tokens.ts`). A running daemon dials within seconds.

**What the relay sees.** Who dials, when, and how much: never what. Every event, call and answer crosses as an
AES-256-GCM box (`src/core/seal.ts`) under a key that rides in the pairing link's fragment, which no browser or app
sends to a server. The first daemon to dial an id claims it; the relay keeps the hash of its bearer and of the
phone key it vouches for, and lets in no other daemon there and no other phone. A call the daemon did not seal for,
one older than a minute, or one it has run already is not run: a relay that keeps a box gets nothing done twice.

What a phone may do is the list in `src/core/relay.ts` (`RELAY_METHODS`); what it may never do is `RELAY_NEVER`,
refused by the daemon whatever the phone holds. A turn typed on the phone runs no `!` line and only the slash
commands in `RELAY_COMMANDS`; the daemon marks the phone's turns itself.

**What it costs.** An object is billed while it is awake, so it sleeps whenever it can. Events go up only while a
phone listens: the relay says `watch on` as a phone's stream opens and with each of its 15-second heartbeats, and
`watch off` as the last one closes. The daemon keeps its last 200 events meanwhile and sends them first when a watch
begins, each under the seq it was given as it happened, so a phone that opens late still reads the recent
conversation, and the relay drops what it holds already. A watch lapses on its own 45 seconds after the last word, so
a lost `off` never leaves a Mac sending. A Mac whose agents work all day, with the phone in a pocket, wakes nothing;
calls, answers and pings work as before.

**Live worker updates.** Wire 2 also carries partial worker text, thinking status, tool preparation and running
command output while a phone watches. These sealed events have an optional `live: true` delivery hint; the relay
forwards them without keeping or replaying them. The daemon coalesces repeated values within each batch and drops
them when the watch ends. Screen images and other local-only events remain excluded. Deploy this relay first,
then update the Mac and iOS app. A Mac connected to an older relay keeps sending completed messages only, so
partial output cannot displace saved history in that relay.

**The pass.** A relay may carry phones only for a pass signed by a key it trusts: set `PASS_KEY` to the base64url SPKI
of a P-256 public key, and every phone request (the stream, a call, the page) must send `x-briefy-pass:
<payload>.<sig>` — the payload base64url JSON `{"v":1,"d":"<daemon id>","exp":<unix ms>}`, the signature ECDSA P-256 /
SHA-256 over the payload's letters, raw r‖s, base64url. A missing, expired or wrong pass is answered `402 Briefy Pro
needed` by the Worker, before any object wakes; a pass that verifies is remembered in the isolate until its exp. The
daemon's socket needs none. A browser carries no pass, so with `PASS_KEY` set the page answers 402 too: `briefy relay`,
or a relay you deploy yourself without `PASS_KEY`, serves it. Unset — the default, here and on `briefy relay` — nothing
is checked. To switch it on, uncomment the `[vars]` lines in `wrangler.toml`, put the key in, and deploy:

```
[vars]
PASS_KEY = "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE…"
```

**Erasing.** `POST /erase/<daemon id>` with `authorization: Bearer <ERASE_KEY>` deletes what the relay keeps of a Mac, its
claim, and drops the sealed messages held for a late phone (`src/harness/relay-erase.ts`). Set the secret with
`npx wrangler secret put ERASE_KEY`; unset, there is no such path. Unpair the Mac first: one that still dials claims its
id again.

`src/harness/relay-pass.ts` is the check, and `src/harness/relay-pass.test.ts` its test vector.

`src/harness/relay-worker.ts` is the Worker's entry and nothing in `src/` imports it, so `knip.json` lists it as an entry.
