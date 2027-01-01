# Phones

**Status:** Done (2027-01-01; confirmed by the owner on the phone); agreed 2027-01-01; broken down from product 0005 on 2027-01-01) · **Project:** hub (`hub/`)
**Related:** host 0008 PC-only work, client 0007 Mobile
**Product feature:** [0005 Mobile app](../../../features/0005-mobile-app/README.md)

## Goal
The hub side of phones: a phone sign-in per person next to the PC's, pairing, one connection at a time, serving the mobile app over HTTPS, notifications, revoking a phone.

## Carried over from product 0005
- **One PC and one phone sign-in per person, one connection at a time** (decisions 2, 4): both stay signed in; connecting one puts the other on "in use on your phone/PC" with "Use here"; the PC takes over when used (decision 6). Changes hub 0001 decision 7.
- **Pairing from the PC app with a QR code, only the first time** (decisions 3, 5, 18): the QR opens `https://<machine>.<tailnet>.ts.net/m/` with a one-time code; the phone redeems it for its own phone sign-in.
- **HTTPS through `tailscale serve`** in front of the hub (decision 12); PC apps keep plain http on the Tailscale IP.
- **Serving the mobile build at `/m/`**; `huddle-hub publish-app` publishes it too; the phone loads the new version on its next open (decision 18).
- **Web Push notifications** (decisions 7, 13): new questions for you when you aren't connected anywhere (at most one every few minutes), something needs your PC, and for owners an approval waiting or a Planning reply/proposal.
- **The app lock** (decisions 14, 16): fingerprint or screen lock through WebAuthn every time the app opens; a passkey made at pairing.
- **Revoking the phone alone** from Hub > Users or the person's PC app (decision 14): its connection ends, its sign-in and push subscription are deleted.
- **The whole Hub section works on the phone** (decision 11).
- **Testing** (decision 21): hub tests for the phone sign-in, one connection at a time, pairing, revoking and push sending.

## Decisions
| # | Decision | Why |
|---|---|---|
| 1 | **A `devices` table**: person, kind (`pc`/`phone`), token hash, push subscription, created and last seen; at most one `pc` and one `phone` per person. The PC sign-ins move there from `people.token_hash` (a migration); revoking deletes the row. No passkey column (decision 3). Dropped: extra columns on `people` | Recommended and chosen (2027-01-01); room for iOS or a second phone later |
| 2 | **The pairing code is random, single use and valid 10 minutes**, made by the PC app's "Add a phone" (asked of the hub) and shown as a QR and as text; pairing a new phone replaces the person's old phone sign-in. Dropped: valid until used | Recommended and chosen (2027-01-01); a photo of the QR is useless later |
| 3 | **The fingerprint lock is checked only on the phone**: the app asks for it before showing anything; the hub only sees the phone's token. Dropped: the hub checking a passkey at each sign-in | The owner (2027-01-01), reason not recorded |
| 4 | **Web Push with the `web-push` npm library**; the VAPID keys are made at the first start and kept in the hub's data folder; subscriptions per phone device. Dropped: our own implementation | Recommended and chosen (2027-01-01) |
| 5 | **"Use here": the hub ends the replaced connection with "in use on your phone/PC"**, and that app doesn't reconnect until its person taps "Use here" (no ping-pong). The project's host sees the person's device kind change, and the lead gets an event. Dropped: keeping it connected read-only | Recommended and chosen (2027-01-01) |
| 6 | **The hub learns its HTTPS address from Tailscale** (`tailscale status --json`) at start and checks that `tailscale serve` forwards HTTPS to it; Hub > Projects shows "Phones: ready" or the one command to run; `--https-name` overrides. Dropped: setting it by hand only | Recommended and chosen (2027-01-01) |
| 7 | **Hosts report events; the hub decides who gets a push.** Over IPC a host reports a batch ready for someone, PC work waiting for someone, an approval waiting, a Planning reply or proposal. The hub pushes to that person's phone only when they aren't connected anywhere (PC-work pushes always), at most one "new questions" push per 10 minutes per person. Dropped: hosts sending pushes themselves | Recommended and chosen (2027-01-01) |

## Open questions
None.

## Built (2027-01-01)
- **Protocol 2.1 (hub side, `host/protocol/src/hub.ts`):** the first message `pair` (code from the PC app); requests `hub.pair.create`, `hub.push.subscribe` (a subscription or null), `hub.device.revoke` (own device, or anyone's for the hub owner); `hub.welcome` gains `device`, `devices`, `push.publicKey` and `phones` (`url`, `ready`, `hint`); pushes `hub.devices`; `hub.ready` carries a `ticket`; `refused` carries `elsewhere` (`pc`/`phone`); the hub view lists each person's `devices` and `phones`. `HubToHost` `disconnect` carries `elsewhere`, and the host refuses its connection with `duplicate` and the same `elsewhere`.
- **Store:** the `devices` and `pairing_codes` tables (migration 3, below); `personByToken` returns the person and the device; `createPairing`, `redeemPairing` (a new phone replaces the old one), `revokeDevice`, `setPush`, `touchDevice`; invites, revoke, remove and adopt write and read `devices`.
- **Sign-in:** a connection knows its device. Signing in on the other kind of device refuses the earlier connection with `duplicate` + `elsewhere` ("in use on your phone" / "in use on your PC") and disconnects that person from every project the same way; the app doesn't reconnect by itself (decision 5). The same kind again keeps today's "connected again from another window" refusal. A phone's pass says `device: phone` and is never `local`.
- **Pairing:** `hub.pair.create` (PC only) answers the code, the QR address `https://<name>.ts.net/m/#pair=<code>` (null while phones aren't set up) and the expiry. A phone sends `pair` as its first message; wrong codes count towards the same attempt limit as invite codes.
- **Tickets:** browsers can't put an Authorization header on a WebSocket, so `hub.ready` carries a single-use ticket (60 s) for `?ticket=` on the project's path; the hub checks it like a token and forwards with the pass.
- **Push (`src/push.ts`):** `web-push` with VAPID keys made at the first start in `vapid.json` in the hub's data folder. The hub listens to each host's `notify`: `pc` always, `approval` and `planning` only when the person isn't connected anywhere. "New questions": when a person's waiting count on a project grows while they are connected nowhere, at most one per 10 minutes per person. A subscription the push service reports gone (404/410) is removed.
- **Phones' address (`src/tailscale.ts`):** at start and every 5 minutes, `tailscale status --json` gives the machine's `.ts.net` name and `tailscale serve status --json` whether HTTPS on 443 forwards to the hub's port; otherwise `phones.hint` holds the one command to run (`tailscale serve --bg --https=443 http://127.0.0.1:7420`). `--https-name` overrides the name.
- **The phone app at `/m/`:** static files from `mobile/` in the hub's data folder; unknown routes without an extension get `index.html`; `index.html`, `sw.js` and the manifest are `no-cache`, the rest immutable; 503 until published. `huddle-hub publish-app` also copies `client/out/mobile` (or `--mobile <folder>`) there, swapped in whole.
- **Tests:** `test/phones.test.ts` (pairing and single use, one connection at a time both ways, the phone can't pair, tickets and no `local` for phones, pushes by kind and the questions gap, a gone subscription, revoking the phone alone and the devices in the view, `/m/`), a store test for pairing. 33 hub tests and 244 host tests pass. The migration was tried on a copy of the real hub store: both people kept their PC sign-in.

- **Later, for client 0007 (2027-01-01):** project cards carry `waitingForPc` (from the host's `state`), and `GET /api/cards` (Bearer token of either device) answers the person's cards without taking the connection: the PC's "in use on your phone" screen shows what waits for it from there. Test in `phones.test.ts`; 34 hub tests pass.

### Differences from the documents
- **A ticket for the browser's WebSocket** (not in the decisions): a transport detail the phone needs, because browsers can't send the token in a header.
- **`people.token_hash` stays as an empty column** and `people.replaced_token_hash` stays on `people` (the "you joined from another device" answer for an old PC token): SQLite can't drop columns cheaply, and nothing reads the old column.

## Database
Migration: a `devices` table (person, kind pc/phone, token hash, push subscription JSON, created_at, last_seen; unique per person and kind); the PC tokens move there from `people.token_hash`; a `pairing_codes` table (code hash, person, expires_at, used_at). The VAPID keys live in a file in the hub's data folder, not the database.

## Commits
| Commit | Date | Release | What |
|---|---|---|---|
| [77f775f](https://github.com/PuyaYavari/huddle_host/commit/77f775f0e9959a38d0e586c1694a7eb387bada5e) (host) | 2027-01-01 | | 2.1 hub protocol for phones; a project disconnect with `elsewhere` |
| [f5a8917](https://github.com/PuyaYavari/huddle_hub/commit/f5a89178727f00020df3dc49f936d214765ba256) | 2027-01-01 | | Devices, pairing, one connection at a time, tickets, push, `/m/` |
| [e90041a](https://github.com/PuyaYavari/huddle_hub/commit/e90041ae7e0870182ff42575302338799b5b6fbf) | 2027-01-01 | | waitingForPc on cards, GET /api/cards (for client 0007) |
