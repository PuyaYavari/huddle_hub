# Huddle hub

Runs one Huddle installation for several projects (product feature 0004 Multi-project hub): the accounts, devices and invites, the projects and who may open which, a host process (lead and builder) per project started on demand and stopped when idle, one address and port (7420) that forwards each project's WebSocket, git and files to its host, the desktop app's installer and updates, usage across projects and an activity log. Product goal, architecture, settled decisions and how we work: the root `CLAUDE.md` (Huddle_Root).

## Status
0001 Hub is being discussed (broken down from product 0004 on 2027-01-01). No code yet.

## Stack
Intended: TypeScript (ESM, strict) on Node 24 or newer (`node:sqlite`), `ws`, `zod` 4, Vitest, like the host. Depends on `@huddle/protocol` in `../host/protocol` by path (product 0004 decision 21).

## Code structure
Filled in as code arrives.

## Conventions
- Never talks to Claude itself: the hosts it starts do.
- Hosts behind the hub listen only on 127.0.0.1; only the hub faces the network.

## Commands
Filled in as code arrives.
