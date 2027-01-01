# Hub

**Status:** Discussing (broken down from product 0004 on 2027-01-01) · **Project:** hub (`hub/`)
**Related:** host 0007 Behind the hub, client 0006 Projects
**Product feature:** [0004 Multi-project hub](../../../features/0004-multi-project-hub/README.md)

## Goal
The hub itself: one process (`huddle-hub start`, in a console window) that holds the accounts and projects, runs a host per project, decides access and forwards the app's connections.

## Carried over from product 0004
- **Projects** (decisions 1, 19): a name and a root folder anywhere on disk; adding one checks it's a git repo with a remote the lead can pull from and push to, creates the host's data folder and a local port, offers a starter `huddle.json` guessed from the stack (the owner edits it, the lead commits it), and per-project settings (lead model and effort, builder on/off; defaults from the hub).
- **Host processes** (decisions 2, 5, 18): one child `huddle-host` per project; started on demand when someone opens the project, stopped after the idle time (default 2 h) once nobody's connected and the lead has nothing queued; start/stop by hand and "always on" for the hub owner; restarted up to 3 times in 10 minutes after a crash, then failed with the last log lines.
- **Accounts and access** (decisions 3, 6, 11): one account per person; invites join the hub and can grant projects and roles; devices revoked at the hub; access per (person, project): none / developer / owner; the hub owner manages everything; losing access disconnects at once.
- **Sign-in and forwarding** (decisions 4, 13): the app signs in at the hub with its token; opening a project, the hub forwards `/p/<project>/…` (WebSocket, git, files) to that host on 127.0.0.1 with a short-lived pass (person, role, expiry) signed with a key shared only by the hub and its hosts.
- **Badges across projects** (decision 14): what waits for someone in a project they aren't connected to (kept questions, commands) is sent to their app through the hub.
- **Port 7420, the old apps and the app files** (decisions 15, 16, 22): the hub takes 7420 and answers 0.3.x apps with "update required" (protocol 2.0); it serves the installer and updates (`huddle-hub publish-app`).
- **Usage** (decision 17): all leads use the machine's `claude login`; the hub collects usage per project and day and pauses every lead when one hits the limit.
- **Adopting PuyaCraft** (decision 7): the running host's data folder becomes the first project with its data kept; its owner and developers become hub accounts with their tokens, so apps move without a new invite.
- **Activity log** (decision 11): hosts started/stopped, access changes, sign-ins.
- **Testing** (decision 23): tests with real child hosts on localhost; a dry run of the PuyaCraft migration on a copy before the real move.

## Decisions
| # | Decision | Why |
|---|---|---|

## Open questions
- The hub's store schema and how the PuyaCraft import maps its developers and tokens.
- The pass: format, signing, lifetime, how the host receives it.
- The hub ↔ host control channel (state, usage, waiting counts, settings, stop).
- The app ↔ hub messages (protocol 2.0): sign-in, project list, open, badges, owner actions.
- The HTTP routes and how forwarding handles git and downloads.
- The command line (`start`, `publish-app`, `add-project`, adopting a host).

## Database
A new store (SQLite, numbered migrations): people, devices/tokens, invites, projects, access, usage, activity (details to be decided).

## Commits
| Commit | Date | Release | What |
|---|---|---|---|
