# Phones

**Status:** Discussing (broken down from product 0005 on 2027-01-01) · **Project:** hub (`hub/`)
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

## Open questions
- The store: how phone sign-ins, pairing codes, passkeys and push subscriptions are kept.
- The pairing code: format, lifetime, single use.
- "Use here": exactly what happens to the other connection, and what the lead is told.
- The lock: checked by the hub (the passkey is part of signing in) or only on the phone.
- Web Push: the keys (VAPID), where they're kept, a library or our own code, what the hub knows to send "new questions" and "needs your PC".
- The HTTPS address: how the hub learns its `.ts.net` name for the QR, and the `tailscale serve` setup.

## Decisions
| # | Decision | Why |
|---|---|---|

## Commits
| Commit | Date | Release | What |
|---|---|---|---|
