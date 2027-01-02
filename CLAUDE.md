# Huddle hub

Runs one Huddle installation for several projects (product feature 0004 Multi-project hub): the accounts, devices and invites, the projects and who may open which, a host process (lead and builder) per project started on demand and stopped when idle, one address and port (7420) that forwards each project's WebSocket, git and files to its host, the desktop app's installer and updates, usage across projects and an activity log. Product goal, architecture, settled decisions and how we work: the root `CLAUDE.md` (Huddle_Root).

## Status
0001 Hub is Done (2027-01-01). 0002 Phones (product 0005 Mobile app) is Done (2027-01-01). 0003 Activity on cards (product 0007) is In progress. 0004 Starting projects (product 0008) is In progress: built, waiting for a real project. Phones reach the hub at `https://<machine>.<tailnet>.ts.net/m/` through `tailscale serve`. Where a live hub runs on this machine: `CLAUDE.local.md`.

## Stack
TypeScript (ESM, strict) on Node 24 or newer (`node:sqlite`), `ws`, `zod` 4, Vitest, like the host. Depends by path on `@huddle/protocol` (`../host/protocol`) and `@huddle/host` (`../host/server`): it imports the host's compiled helpers and forks the host's `dist/cli.js`, so **build the host first** (`npx tsc -b protocol server` in `host/`).

## Code structure
- `src/cli.ts`: `huddle-hub start | adopt | publish-app | status`.
- `src/hub.ts`: `Hub`, the HTTP/WebSocket server on 7420: `/ws` (the app's hub connection: hello/join, `hub.*` requests, pushes), `/p/<id>/ws` and `/p/<id>/git/root` (checked, then forwarded with the pass), `/download` and `/app/` (the host's `AppReleases`); idle stops, the shared usage pause.
- `src/processes.ts`: `ProjectProcess`, one forked host per project and its IPC (`HubToHost` / `HostToHub` in the protocol); `launch`, `handle`, `exited` and `send` are protected so a subclass can replace the child process.
- `src/inprocess.ts`: `InProcessProject`, for tests only (the app's service and e2e tests): runs a project's `Host` in the test's own process instead of forking. `HubOptions.processFactory` and `isLocal` let tests plug it in and say who counts as on the hub's computer.
- `src/starting.ts` (hub 0004): `ProjectStarter`: checks a new project's folder, makes it, creates the repositories in stored steps that can be retried (git and `gh` with argument lists, never a shell), publishes a local project later. `src/templates.ts` fills in `templates/` (`multi`: a root with submodules; `single`: one repository; `parts/`: text both use). The templates stay generic, like all committed files.
- `src/push.ts`: Web Push to phones (`web-push`, VAPID keys in `vapid.json` in the data folder). `src/tailscale.ts`: the phones' HTTPS address from `tailscale status` / `tailscale serve status`.
- `src/proxy.ts`: the reverse proxy. `src/store.ts`: `HubStore`. `src/adopt.ts`: adopting a host. `src/starter.ts`: starter huddle.json.
- `test/`: `store.test.ts`, `hub.test.ts` (real host processes, no lead), `phones.test.ts` (hub 0002), `starting.test.ts` and `starting-hub.test.ts` (hub 0004: real git, a fake `gh` over bare repositories from `starting-rig.ts`, never GitHub), `wsclient.ts` (a scripted WebSocket client). Tests pass `phones` and `pushSender` so they never ask Tailscale or a push service. `test/setup.ts` (from `vitest.config.ts`) points `HUDDLE_HOME` at a temporary folder, so projects the tests add never leave data in the machine's real `%LOCALAPPDATA%\Huddle`.
- Devices (hub 0002): each person has at most one `pc` and one `phone` sign-in (`devices` table), one connection at a time; the phone app is served at `/m/` from `mobile/` in the data folder and reached over HTTPS through `tailscale serve`.

## Conventions
- Never talks to Claude itself: the hosts it starts do.
- Hosts behind the hub listen only on 127.0.0.1; only the hub faces the network.

## Commands
- `npm install`, then `npx tsc -p .` (build) and `npx vitest run` (tests, ~5 s; they start real host processes from `../host/server/dist`).
- `node dist/cli.js start [--owner <name>] [--local-only] [--no-lead] [--https-name <name.ts.net>]`: the hub on 127.0.0.1 and the Tailscale address, port 7420.
- `node dist/cli.js publish-app [--from <folder>] [--mobile <folder>]`: the desktop installer and the phone app.
- `node dist/cli.js adopt --codebase <dir> [--data <host data>] [--name <name>]`, `node dist/cli.js publish-app [--from <client/release>]`, `node dist/cli.js status`.
