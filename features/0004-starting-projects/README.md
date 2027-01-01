# Starting projects

**Status:** Discussing (started 2027-01-02, broken down from product 0008) · **Project:** hub (`hub/`)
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

## Open questions
1. The exact steps, their order, and how each is checked before a retry.
2. How the hub tells that a folder holds only what Huddle created.
3. The content of the generic templates.
4. The default place before the owner has set one.
5. How a local project's submodules are published later (their addresses change).

## Database
A new migration: a setup state on projects (existing rows become ready), the confirmed setup with its steps and results, and the default place. Additive. To be detailed.

## Commits
| Commit | Date | Release | What |
|---|---|---|---|
