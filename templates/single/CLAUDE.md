# {{NAME}}

{{ROLE}}

## Goal
{{GOAL}}

**Users:** {{USERS}}

**Start here for the state of the project:** `features/README.md` (its features in the order they were started, and the **Plan**).

## Status
Nothing built yet. Features start as discussions (see below, "Development process").

## Stack
{{STACK}}

## Code structure
Filled in with the first implemented feature: folders, layers, naming, where tests live.

## Conventions
Filled in as they're agreed: error handling, patterns, UI rules.

## Commands
Filled in with the first code: build, test, run, release.

## Settled decisions
{{DECISIONS}}

**To be decided:**
{{UNDECIDED}}

## Development process (important: the agreed way of working)
Every feature goes through two phases. **No code before the feature's document is agreed.**

{{DISCUSS}}
2. **Build.** Claude implements the agreed feature end to end from its document (code, tests, migrations, docs), runs the tests, and tries it on a device when possible. If the implementation needs to differ from the document, stop and discuss it with the user, then update the document. When done, the document reflects what was actually built and lists its commits.

Feature status values: `Discussing` → `Agreed` (ready to build) → `In progress` → `Done`; also `Postponed` or `Dropped` (keep the folder and record why).

## How we work
- **Roles**: the user decides what to build, one feature/step at a time, following the development process above. Claude brainstorms and asks during discussion, then implements end to end (all projects involved + tests + docs), runs the tests, and tries things on a device when possible. **Claude asks before every release and every outward step** (pushing release tags, deploying, creating repos, cloud consoles, anything with the user's accounts or secrets) unless the user has explicitly handed a step over; record such hand-overs here.
- **Docs are part of every change**: update this file in the same step.
- **Feature logs**: each feature has `features/NNNN-<feature>/README.md`, numbered in the order the features were started, like a git history (a feature takes the next number when its folder is created, i.e. when its discussion starts; numbers never change, even for postponed or dropped features). The index `features/README.md` lists them in that order; other docs about a feature go in its folder. Each records what the feature does, requirements, every decision with its reason, dropped alternatives, scenarios, flows, risks, future plans, and a table of the commits that changed it (short hash linked to {{COMMIT_LINK}}, date, release tag if any, a few words). Update the log in the same step as the change, and start a new folder for a new feature. A commit can't contain its own hash, so add its row right after committing, in a small follow-up commit that isn't listed itself. If a reason wasn't given, write that it wasn't recorded instead of guessing.
- **Plan**: `features/README.md` also holds the plan: agreed next steps in order, and unscheduled items. Keep it current whenever the user decides something about future work.
- **Database impact of every feature**: each feature log has a `## Database` section that says exactly how the database changes: tables, columns, constraints, indexes and sequences added, changed or dropped; the migration file(s); data migrations or backfills and what happens to existing rows; whether the migration is backwards-compatible / rollback-safe (if not: back up before deploying); or plainly "No database changes". Write it while planning, and correct it after implementing. Once a database exists, keep a schema document (e.g. `DATABASE.md`: diagram + table details + migration history) and update it with every migration.
- **Releases**: filled in when the first release process exists.
- **People and machines**: personal or machine-specific notes go in a `CLAUDE.local.md` next to this file, listed in `.gitignore`.
