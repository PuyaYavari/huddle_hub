# {{NAME}}

Workspace root. This repo{{ROOT_URL}} holds the product-wide docs and points to the project repos as **git submodules**. Each project has its own CLAUDE.md with the details; this file is the shared context.

## Goal
{{GOAL}}

**Users:** {{USERS}}

**Start here for the state of the product:** `features/README.md` (product features in implementation order, and the **Plan**: what's agreed next and what's unscheduled). Details per project: `<project>/features/`.

## Projects
| Folder | What | Stack | Details |
|---|---|---|---|
{{PROJECT_ROWS}}

## Architecture
To be decided feature by feature.

VS Code: open `{{WORKSPACE}}` (multi-root: the root plus one folder per project).

## Settled decisions
{{DECISIONS}}

**To be decided:**
{{UNDECIDED}}

## Development process (important: the agreed way of working)
Every feature goes through two phases. **No code before the feature's documents are agreed.**

{{DISCUSS}}
2. **Then, depending on the level:**
   - **Product (root) feature** → Claude breaks it down into project features (one or more per app/backend), creates their folders with as much detail as possible carried over from the discussion, links them from the product feature, and tells the user which ones to go to next. Each project feature then gets its own discussion (phase 1) before it's built.
   - **Project feature** → Claude implements it end to end from the agreed documents (code, tests, migrations, docs), runs the tests, and tries it on a device when possible. If the implementation needs to differ from the document, stop and discuss it with the user, then update the document. When done, the document reflects what was actually built and lists its commits.

A smaller piece of work inside an existing product feature can be discussed in its own document in that feature's folder (e.g. `features/0005-<feature>/<topic>.md`), then broken down the same way.

Feature status values: `Discussing` → `Agreed` (ready to build / to break down) → `In progress` → `Done`; also `Postponed` or `Dropped` (keep the folder and record why).

## How we work
- **Roles**: the user decides what to build, one feature/step at a time, following the development process above. Claude brainstorms and asks during discussion, then implements end to end (all projects involved + tests + docs), runs the tests, and tries things on a device when possible. **Claude asks before every release and every outward step** (pushing release tags, deploying, creating repos, cloud consoles, anything with the user's accounts or secrets) unless the user has explicitly handed a step over; record such hand-overs here.
- **Docs are part of every change**: update the CLAUDE.md of each project touched (and this file for product-wide changes) in the same step.
- **Feature logs**: each project keeps `features/NNNN-<feature>/README.md`, numbered per project in the order the features were started, like a git history (a feature takes the next number when its folder is created, i.e. when its discussion starts; numbers never change, even for postponed or dropped features). The index `features/README.md` lists them in that order; other docs about a feature go in its folder. Each records what the feature does, requirements, every decision with its reason, dropped alternatives, scenarios, flows, risks, future plans, and a table of the commits that changed it (short hash linked to {{COMMIT_LINK}}, date, release tag if any, a few words). Update the log in the same step as the change, and start a new folder for a new feature. A commit can't contain its own hash, so add its row right after committing, in a small follow-up commit that isn't listed itself. If a reason wasn't given, write that it wasn't recorded instead of guessing.
- **Product features** (`features/` in this root repo): the overall capabilities, numbered the same way (the next number when the feature's discussion starts). Each has the goal, what it covers, key product decisions, its sub-features per project (links to the project feature logs) and its future. Product-level discussion results (requirements, use cases, flows, domain rules, risks, open questions) go here too; app-specific details go into the project features after the breakdown. Every project feature belongs to exactly one product feature and links back to it (`**Product feature:**` line). `features/README.md` also holds the **Plan**: agreed next steps in order, and unscheduled items. When work on an item starts, it becomes a sub-feature of an existing product feature or a new numbered one, and leaves the plan. Keep the plan current whenever the user decides something about future work.
- **Database impact of every feature**: each feature log has a `## Database` section that says exactly how the database changes: tables, columns, constraints, indexes and sequences added, changed or dropped; the migration file(s); data migrations or backfills and what happens to existing rows; whether the migration is backwards-compatible / rollback-safe (if not: back up before deploying); or plainly "No database changes". App features name the backend feature that makes the change. Write it while planning, and correct it after implementing. Once a database exists, keep a schema document (e.g. `<backend>/DATABASE.md`: diagram + table details + migration history) and update it with every migration.
- **Git (submodules)**: commit inside the project repo first; then commit in this root repo to move the submodule pointer, so the root records which versions belong together. Clone everything with `git clone --recurse-submodules`; after pulling the root, `git submodule update --init`.
- **Releases**: filled in when the first release process exists.
- **People and machines**: personal or machine-specific notes go in a `CLAUDE.local.md` next to a CLAUDE.md, listed in `.gitignore`.
