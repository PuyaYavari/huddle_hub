# Starting projects

**Status:** Done (2027-01-02: the owner started a real project with it, local only; creating repositories on GitHub is tested against a fake `gh` only, not yet with real ones) · **Project:** hub (`hub/`)
**Related:** host 0010 Project setup discussion, client 0009 Start a project
**Product feature:** [0008 Start a project](../../../features/0008-start-a-project/README.md)

## Goal
Start a project from a name, create its structure from the templates once the owner confirms, and publish a local one to GitHub later.

## Decisions (carried over from product 0008)
| # | Decision | Why |
|---|---|---|
| 1 | **Starting makes the folder as a local git repository with a minimal CLAUDE.md and adds the project as "Setting up"**; the hub remembers the default place for new projects | Product decisions 3, 5 |
| 2 | **The templates ship in this repository**, generic, in two sets: root plus submodules, and a single repository | Product decisions 4, 16 |
| 3 | **The hub runs every git and GitHub step after the confirmation**: folders, repositories, submodules, a starter huddle.json without commands, and with GitHub checked the repositories there (through `gh`) and the first push | Product decisions 7, 12, 13, 15 |
| 4 | **Each step's result is stored; a failed one can be retried, renamed or continued local only.** Nothing on GitHub is deleted automatically | Product decision 10 |
| 5 | **Cancelling removes the project and deletes its folder only if it holds nothing but what Huddle created** | Product decision 8 |
| 6 | **A project without a remote is allowed when it was started here as local only; "Publish to GitHub" creates its repositories later** | Product decision 9 |
| 7 | **Hub owner only** | Product decision 11 |

## Decisions (this feature)
| # | Decision | Why |
|---|---|---|
| 8 | **Repositories are named with the product as prefix by default** (`Game_Root`, `game_backend`, `game_app`), editable on the card; folders stay short (`backend/`). Dropped: project names alone, as the owner's command does | Recommended and chosen (2027-01-02): two products with a "backend" would clash on one account |
| 9 | **Cancelling also deletes the discussion** (the host's data folder of this setup), after asking. Dropped: keeping it and offering to resume | Recommended and chosen (2027-01-02): the data folder follows from the project's path, so the same name would otherwise bring the old talk back |
| 10 | **Before a default place is set, the form suggests the parent folder most of the hub's projects share**, or Documents; the place last used becomes the default. Dropped: asking the first time | Recommended and chosen (2027-01-02) |
| 11 | **The templates hold the owner's full development process, made generic**: no personal details, worded for both Huddle and plain Claude Code. Dropped: a shorter version; the lead offering to trim it | Recommended and chosen (2027-01-02) |
| 12 | **The account is chosen from the logged-in one and its organizations.** Dropped: the logged-in account only | Recommended and chosen (2027-01-02) |
| 13 | **Once a repository exists on GitHub, a failed creation offers only Retry**, not "continue local only". Dropped: continuing locally anyway | Recommended and chosen (2027-01-02): it would leave the project half on GitHub |

## Design
**Starting**
1. Check the name, the folder (missing or empty) and git's user name and email. Nothing is made if a check fails.
2. Make the folder, `git init -b master`, write and commit a minimal CLAUDE.md, add the project as `setting-up`, give the hub owner the owner role, and start its host in setup mode.

**Creating, after the confirmation.** Each step is stored when done, and checks whether its result already exists before it runs, so a retry never makes anything twice:
1. With GitHub: check the gh login, and that every repository name is free, before anything is made.
2. Each sub-project: folder, `git init`, its CLAUDE.md, README.md and features/README.md, first commit.
3. With GitHub: create each sub-project's repository and push it.
4. The root: CLAUDE.md, README.md, features/README.md, the VS Code workspace, a starter huddle.json without commands; the sub-projects as submodules (their GitHub address, or `./<folder>` when local); commit.
5. With GitHub: create the root repository and push it.
6. Restart the host with a fresh lead to fill in the docs (host 0010); `ready` when it reports back.

A single repository skips steps 2 and 3 and uses the smaller template set.

**Retry:** from the failed step. If GitHub says a name is taken, the owner can change it. A repository counts as ours only if the hub recorded creating it; any other with that name is a conflict, never pushed to.

**Continue local only:** possible while no repository has been created on GitHub; after that, only Retry (some would be there and some not).

**Publish to GitHub (local projects):** the same GitHub checks; create and push each sub-project, change the submodule addresses to GitHub's, commit in the root, create and push the root. The same stored steps and retry. Waits until the project's agents are idle.

**Cancel:** before the confirmation only. The folder is deleted when its files and commits are exactly those the hub made; otherwise it stays and the owner is told where.

**Running git and gh:** with argument lists, never through a shell, since names come from a form. gh uses the login of the hub's computer; the hub stores no GitHub token and writes none to its log.

**As built (small details added while implementing):**
- The templates also write a `.gitignore` with `CLAUDE.local.md`, so each repository can have uncommitted machine notes.
- A publishing that failed is retried with the same request (`hub.project.publish`), not the creation's retry. It publishes the submodules the root has at that moment.
- Cancelling waits up to 20 s for the lead to end its turn, then deletes the folders in the background.
- While the folders are being created, the project's host doesn't run and the project can't be opened or removed.

## Testing
- Temporary folders, real git and a fake gh: both template sets (no placeholder left), local and GitHub, a failure at every step followed by a retry, a taken name, a hub restart halfway, cancelling with and without the owner's own files, publishing later, a recursive clone of the result, owner only.
- The real project on the owner's hub (product decision 18).

## Open questions
None.

## Database
One new migration in the hub's store, additive:
- **projects:** new columns `setup` (setting-up, creating, failed, writing-docs, ready; existing rows become ready) and `local_only` (existing rows: 0).
- **project_setups** (one per started project, deleted with it): `kind` (create, publish), `seed_commit` (the commit made at the start), `card`, `github`, `steps` and `created` (the repositories the hub made) as JSON, `started_at`, `finished_at`.
- **settings** (key, value): `place`, the default place for new projects.

Additive: an older hub ignores them, but would show a project that is still being set up as an ordinary one.

## Commits
| Commit | Date | Release | What |
|---|---|---|---|
| [12dee5b](https://github.com/PuyaYavari/huddle_hub/commit/12dee5b93981c428ecaaa3b98ca4ac965062c834) | 2027-01-02 | | Templates, the creation steps, GitHub, cancelling, publishing later |
| [6684a55](https://github.com/PuyaYavari/huddle_hub/commit/6684a55f3ee58d922b64b92b800ace2dc2d164a2) | 2027-01-02 | | Publishing uses the submodules there now; docs |
| [5eec5bd](https://github.com/PuyaYavari/huddle_hub/commit/5eec5bd657d566f543137ddd0c2588fd52d7b4c1) | 2027-01-02 | | Test time limits that fit a slow CI machine |
