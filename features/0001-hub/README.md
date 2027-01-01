# Hub

**Status:** Done (2027-01-01, confirmed by the owner; agreed 2027-01-01; broken down from product 0004 on 2027-01-01) · **Project:** hub (`hub/`)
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
- **Adopting the first project** (decision 7): the running host's data folder becomes the first project with its data kept; its owner and developers become hub accounts with their tokens, so apps move without a new invite.
- **Activity log** (decision 11): hosts started/stopped, access changes, sign-ins.
- **Testing** (decision 23): tests with real child hosts on localhost; a dry run of the first project's migration on a copy before the real move.

## Decisions
| # | Decision | Why |
|---|---|---|
| 1 | **Hub ↔ host control goes over Node's IPC channel of the child process** (`fork`): state, who is connected, waiting counts, usage and the usage limit, "lead idle", settings, pause, disconnect someone, stop. No extra port or auth (only the parent can use it); it closes by itself when either side dies; messages checked with zod. Dropped: a local WebSocket the host opens to the hub | Recommended and chosen (2027-01-01); shared with host 0007 |
| 2 | **The pass is a header on the forwarded request:** `X-Huddle-Pass: <person id, name, role, expiry>.<HMAC-SHA256>`, the key a random secret the hub gives each host at start over IPC (never on the host's disk), valid 60 s, only to open the connection; the host ignores the header from anything but the hub's forward (it listens only on 127.0.0.1 and the hub strips a client-sent one). Works for WebSocket, git and files alike. Dropped: a first WebSocket message (WebSocket only) | Recommended and chosen (2027-01-01); shared with host 0007 |
| 3 | **Forwarding is a small reverse proxy in the hub for `/p/<project>/…`:** HTTP (git smart HTTP, files) piped with Node's `http`, WebSockets by piping the upgraded socket; the hub checks access and adds the pass first. No dependency. Dropped: the http-proxy library | Recommended and chosen (2027-01-01) |
| 4 | **The host keeps its developer rows, keyed by the hub's person id.** A pass for someone the host hasn't seen adds a row; adopting the first project gives the owner's and the developer's existing rows their hub ids, so their answers, kept questions and history stay theirs. Dropped: hosts keeping no people (every table referring to a developer would change) | Recommended and chosen (2027-01-01); shared with host 0007 |
| 5 | **Command line: `start`, `publish-app`, `adopt`, `status`.** `huddle-hub start` (the first run, with nothing to adopt, creates the owner invite and prints it), `huddle-hub publish-app`, `huddle-hub adopt --codebase <dir>` (imports a stopped host's data folder as a project), `huddle-hub status`. Projects, users and access are managed from the owner's hub view in the app. Dropped: everything on the command line too | Recommended and chosen (2027-01-01) |
| 6 | **Adopting a host makes its owner the hub owner with the same token;** its developers become hub accounts with their tokens and developer access to that project. The owner's and the developer's apps sign in to the hub without a new invite. Dropped: a fresh owner invite | Recommended and chosen (2027-01-01) |
| 7 | **One device per person, as today:** joining from a new device replaces the old one (its token stops working). Dropped: several devices per person | The owner (2027-01-01), reason not recorded |
| 8 | **Sign-in ends with `hub.welcome`:** the person, whether they're the hub owner, their projects (role, state, waiting counts), the newest app version; then pushes for project state changes, badges and access changes. Opening a project is a `project.open` request; the hub wakes the host and replies with its path (`/p/<id>/ws`) once it's ready. Dropped: separate requests for each part | Recommended and chosen (2027-01-01) |
| 9 | **The store** (below): people (one token each), invites with grants, projects with settings, access rows for everyone but the hub owner, usage per project and day, the activity log. The pass key is made at each start and kept in memory only | Proposal accepted (2027-01-01) |
| 10 | **Routes on port 7420:** `/ws` the app's hub connection; `/p/<id>/ws` and `/p/<id>/git/root` forwarded to the project's host (git's token login checked by the hub); `/download` and `/app/…` the app's files; a 0.3.x app's hello gets "update required" | Proposal accepted (2027-01-01) |
| 11 | **The hub owner's requests:** `project.add {name, root}` (checks, starter huddle.json), `project.update {id, idle, alwaysOn, settings}`, `project.remove {id}` (data kept on disk), `project.start` / `project.stop`, `project.huddleJson {id, text}` (saved, the lead commits it), `invite.create {name, grants}` (code and message), `person.remove` / `person.revoke`, `access.set {person, project, role or none}`, `activity.get {limit}`, `hub.state` (projects, people, access, usage by day). Each answers ok or an error; changes are pushed to every owner view | Proposal accepted (2027-01-01) |

## Open questions
None.

## Database
A new store (SQLite, numbered migrations; decision 9):
- `people`: id, name, is_owner, token_hash, device_name, joined_at, last_seen, removed_at
- `invites`: code, name, grants (JSON `[{project, role}]`), created_at, expires_at, used_by
- `projects`: id (slug), name, root, data_dir, port, idle_minutes (default 120), always_on, settings (JSON: model, effort, builder), created_at, removed_at
- `access`: person_id, project_id, role (developer or owner)
- `usage`: project_id, day, tokens_in, tokens_out, cost
- `activity`: id, at, kind, person_id, project_id, text
Adopting a host (decision 6) fills `people` and `access` from its developers and tokens and `projects` with its folder; the host's own store is left as is.

## Built
- `src/store.ts` (`HubStore`): the store below, with invites that grant projects, one token per person (a new device replaces it and the old token is told apart as "replaced"), access where the hub owner owns every project, usage per project and day, the activity log.
- `src/processes.ts` (`ProjectProcess`): one forked `huddle-host start --hub` per project (decision 1); asleep → starting → running → stopping → asleep, or failed; the init message carries the pass key and settings; state, usage, limit and stopping reports come back over IPC; a crash restarts it up to 3 times in 10 minutes, then it's failed with the last lines of its `huddle.log` and stderr; a note for the lead (`event`) is written to `pending-events.json` when the host is asleep.
- `src/proxy.ts`: the reverse proxy (decision 3); drops a client-sent pass and adds the hub's.
- `src/hub.ts` (`Hub`): the routes (decision 10), sign-in and join with the same rules as the host (version check, a wrong-code limit per address, one connection per person), `hub.welcome` with cards and, on the hub's own computer, each project's root (decision 8), `hub.open` → `hub.ready`, the owner's requests (decision 11), pushes of changed cards and of the owner view, idle stops, the shared usage pause, always-on projects started with the hub, the app's files.
- `src/adopt.ts`: `huddle-hub adopt` (decisions 5, 6) runs the host's `export-people` and imports its people with their token hashes; the owner becomes the hub owner when the hub has none; revoked people are left out; the project keeps the host's data folder.
- `src/starter.ts`: the starter `huddle.json` from the stack (gradlew, package.json, pubspec.yaml, Python, .NET).
- `src/cli.ts`: `start` (the first start prints the hub owner's invite), `adopt`, `publish-app`, `status`. Data in `%LOCALAPPDATA%\Huddle\hub` (next to the hosts' folders; `--hub-data` or `HUDDLE_HUB_HOME`).
- Tests (`test/`): the store (8) and the hub with real host processes and no Claude lead (16): sign-in, refusals (bad token, 0.3.x apps get "update client"), a developer's cards and limits, waking a project and forwarding its WebSocket and git with the pass, 401/403/404 on project routes, losing access disconnects and updates the cards, the shared usage pause and resume, the careful stop, a crash restart, invites with grants, signing someone out, adding a project (git and remote checks, starter, huddle.json saved and the lead's note kept), app updates only with a token, the idle stop, failure after three restarts, adopting a host's people and tokens.

### Differences from the documents
- **The hub reuses the host's build** (`@huddle/host` by path, importing its compiled `apps`, `net`, `paths`, `log` and store helpers, and forking its `cli.js`) instead of small copies (product 0004 decision 21 said copies). Reason: the hub and its hosts then always run the same build, and the app-release, network and invite-code code isn't duplicated. Confirmed by the owner (2027-01-01); decision 21 updated.
- **No port column:** each host gets a free local port from the system when it starts; the hub learns it from the host's `ready` report. Nothing needs a fixed port behind the hub.
- **Settings reach a host at its next start** (model, effort, builder); always on starts it at once.
- **Badges count questions only** so far (the host reports waiting questions per person); waiting commands aren't counted yet.
- **Adopting a second host whose person already exists at the hub** (same name) keeps that person's hub token: one device per person (decision 7).

- **Test hooks for the app's tests** (added with client 0006): `HubOptions.processFactory` and `isLocal`, and `src/inprocess.ts` (`InProcessProject`, a host in the test's own process). Not used by `huddle-hub start`.

**Fix after the first new project (2027-01-01, a second project):** the starter guessed `python -m pytest` with Python >=3.10 for a uv project needing 3.13, so the command failed. For Python it now uses the project's runner when locked (`uv run --frozen pytest` with uv.lock, `poetry run pytest` with poetry.lock), takes the version from pyproject's `requires-python`, and leaves out the python requirement under uv (uv fetches Python itself). Tests: `test/starter.test.ts`.

## Commits
| Commit | Date | Release | What |
|---|---|---|---|
| [6cfb317](https://github.com/PuyaYavari/huddle_hub/commit/6cfb31786ea6f2bb0b156a952667a8072a24e93b) | 2027-01-01 | | The hub: store, host processes, proxy, sign-in, owner requests, adopt, CLI; 24 tests |
| [0c0bed9](https://github.com/PuyaYavari/huddle_hub/commit/0c0bed958b976cbbccef94ee8f01f14a88fdf6d2) | 2027-01-01 | | Test hooks and InProcessProject for the app's tests |
| [ecb79f1](https://github.com/PuyaYavari/huddle_hub/commit/ecb79f11b018dea6f858531abf1702b24c5f2439) | 2027-01-01 | | Starter: uv/poetry runners and requires-python |
