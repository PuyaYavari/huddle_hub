# Huddle hub features

One folder per feature, numbered in the order the features were started, like a git history: `NNNN-<feature>/`. A feature takes the next number when its folder is created, i.e. when its discussion starts (see "Development process" in the root `CLAUDE.md`); numbers never change. Each `README.md` records what the feature does, the requirements, every decision with its reason, dropped alternatives, scenarios, flows, risks, future plans, a `## Database` section, and the commits that changed it. Other documents about a feature go in its folder.

| # | Feature | Status | Started | Summary |
|---|---|---|---|---|
| 0001 | [Hub](0001-hub/README.md) | Done | 2027-01-01 | Accounts, projects, access, the pass, forwarding, host processes, usage, activity, serving the app, adopting an existing host. |
| 0002 | [Phones](0002-phones/README.md) | Done | 2027-01-01 | A phone sign-in per person, pairing, one connection at a time, the mobile app over HTTPS, notifications. |
| 0003 | [Activity on cards](0003-activity-on-cards/README.md) | In progress | 2027-01-01 | Project cards show when agents work; pushes for a finished or stopped build. |
| 0004 | [Starting projects](0004-starting-projects/README.md) | In progress | 2027-01-02 | Starting a project from a name: templates, creating repositories with retry, cancelling, publishing later. |
