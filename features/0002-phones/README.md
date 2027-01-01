# Phones

**Status:** In progress (Puya; agreed 2027-01-01; broken down from product 0005 on 2027-01-01) · **Project:** hub (`hub/`)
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
| 3 | **The fingerprint lock is checked only on the phone**: the app asks for it before showing anything; the hub only sees the phone's token. Dropped: the hub checking a passkey at each sign-in | Puya (2027-01-01), reason not recorded |
| 4 | **Web Push with the `web-push` npm library**; the VAPID keys are made at the first start and kept in the hub's data folder; subscriptions per phone device. Dropped: our own implementation | Recommended and chosen (2027-01-01) |
| 5 | **"Use here": the hub ends the replaced connection with "in use on your phone/PC"**, and that app doesn't reconnect until its person taps "Use here" (no ping-pong). The project's host sees the person's device kind change, and the lead gets an event. Dropped: keeping it connected read-only | Recommended and chosen (2027-01-01) |
| 6 | **The hub learns its HTTPS address from Tailscale** (`tailscale status --json`) at start and checks that `tailscale serve` forwards HTTPS to it; Hub > Projects shows "Phones: ready" or the one command to run; `--https-name` overrides. Dropped: setting it by hand only | Recommended and chosen (2027-01-01) |
| 7 | **Hosts report events; the hub decides who gets a push.** Over IPC a host reports a batch ready for someone, PC work waiting for someone, an approval waiting, a Planning reply or proposal. The hub pushes to that person's phone only when they aren't connected anywhere (PC-work pushes always), at most one "new questions" push per 10 minutes per person. Dropped: hosts sending pushes themselves | Recommended and chosen (2027-01-01) |

## Open questions
None.

## Database
Migration: a `devices` table (person, kind pc/phone, token hash, push subscription JSON, created_at, last_seen; unique per person and kind); the PC tokens move there from `people.token_hash`; a `pairing_codes` table (code hash, person, expires_at, used_at). The VAPID keys live in a file in the hub's data folder, not the database.

## Commits
| Commit | Date | Release | What |
|---|---|---|---|
