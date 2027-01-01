# Activity on cards

**Status:** In progress (agreed 2027-01-01, broken down from product 0007 on 2027-01-01) · **Project:** hub (`hub/`)
**Related:** host 0009 Agent activity, client 0008 Activity view
**Product feature:** [0007 Agent activity](../../../features/0007-agent-activity/README.md)

## Goal
Project cards say when a project's agents are working, and phones get the new notifications.

## Decisions (carried over from product 0007)
| # | Decision | Why |
|---|---|---|
| 1 | **Each project card carries `activity`: `building` (the builder is running) or `lead` (the lead is in a turn)**, from the host's `state` | Product decision 9 |
| 2 | **Phone pushes for the new notify kinds** `built` and `stopped`, sent like the others (the hub decides who gets one); the desktop app shows the same as a tray notice | Product decision 4 |

## Database
No database changes.

## What was built
- `src/processes.ts` keeps the `activity` a running host reports (cleared when it exits); `src/hub.ts` puts it on the project cards of running projects.
- `built` and `stopped` notifications: to a connected app as `hub.notice`, else as a phone push (`src/push.ts` kinds).
- Test: `test/phones.test.ts` "shows agents at work on the card, and tells a connected app when a build is ready".

## Open questions
None left.

## Commits
| Commit | Date | Release | What |
|---|---|---|---|
| [24f9819](https://github.com/PuyaYavari/huddle_hub/commit/24f9819b0c23711452c1d70eea54bf0ca708dd2d) | 2027-01-01 | | Activity on project cards; built/stopped as hub.notice or phone push |
