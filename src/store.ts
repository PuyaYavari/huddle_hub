// The hub's store (hub 0001 decision 9): people (one token each, decision 7), invites with the
// projects they grant, projects and their settings, access per person and project, usage per
// project and day, and the activity log. SQLite with numbered migrations, like the host's.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hash, INVITE_LIFETIME_MS, newInviteCode, newToken, normalizeCode } from "@huddle/host/dist/store.js";
import { ProjectSettings, type GithubChoice, type Grant, type SetupCard, type SetupState, type SetupStep, type ProjectSettings as Settings } from "@huddle/protocol";
import type { z } from "zod";

/** Numbered migrations; each runs once, in order. Never edit one that has shipped. */
const MIGRATIONS: string[] = [
  `CREATE TABLE people (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL COLLATE NOCASE,
     is_owner INTEGER NOT NULL DEFAULT 0,
     token_hash TEXT UNIQUE,
     replaced_token_hash TEXT,
     device_name TEXT,
     joined_at TEXT NOT NULL,
     last_seen TEXT,
     removed_at TEXT
   );
   CREATE UNIQUE INDEX people_name ON people(name) WHERE removed_at IS NULL;
   CREATE TABLE invites (
     id INTEGER PRIMARY KEY,
     code_hash TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     is_owner INTEGER NOT NULL DEFAULT 0,
     grants TEXT NOT NULL DEFAULT '[]',
     created_at TEXT NOT NULL,
     expires_at TEXT NOT NULL,
     used_by INTEGER REFERENCES people(id)
   );
   CREATE TABLE projects (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     root TEXT NOT NULL,
     data_dir TEXT NOT NULL,
     idle_minutes INTEGER NOT NULL DEFAULT 120,
     always_on INTEGER NOT NULL DEFAULT 0,
     settings TEXT NOT NULL DEFAULT '{}',
     created_at TEXT NOT NULL,
     removed_at TEXT
   );
   CREATE TABLE access (
     person_id INTEGER NOT NULL REFERENCES people(id),
     project_id TEXT NOT NULL REFERENCES projects(id),
     role TEXT NOT NULL CHECK (role IN ('developer', 'owner')),
     PRIMARY KEY (person_id, project_id)
   );
   CREATE TABLE usage (
     project_id TEXT NOT NULL,
     day TEXT NOT NULL,
     tokens_in INTEGER NOT NULL DEFAULT 0,
     tokens_out INTEGER NOT NULL DEFAULT 0,
     cost REAL NOT NULL DEFAULT 0,
     PRIMARY KEY (project_id, day)
   );
   CREATE TABLE activity (
     id INTEGER PRIMARY KEY,
     at TEXT NOT NULL,
     kind TEXT NOT NULL,
     person_id INTEGER,
     project_id TEXT,
     text TEXT NOT NULL
   );`,
  // Phones (hub 0002 decisions 1, 2): one PC and one phone sign-in per person; the PC tokens move here.
  `CREATE TABLE devices (
     id INTEGER PRIMARY KEY,
     person_id INTEGER NOT NULL REFERENCES people(id),
     kind TEXT NOT NULL CHECK (kind IN ('pc', 'phone')),
     token_hash TEXT NOT NULL UNIQUE,
     name TEXT,
     push TEXT,
     created_at TEXT NOT NULL,
     last_seen TEXT,
     UNIQUE (person_id, kind)
   );
   INSERT INTO devices (person_id, kind, token_hash, name, created_at, last_seen)
     SELECT id, 'pc', token_hash, device_name, joined_at, last_seen FROM people WHERE token_hash IS NOT NULL AND removed_at IS NULL;
   UPDATE people SET token_hash = NULL;
   CREATE TABLE pairing_codes (
     code_hash TEXT PRIMARY KEY,
     person_id INTEGER NOT NULL REFERENCES people(id),
     created_at TEXT NOT NULL,
     expires_at TEXT NOT NULL,
     used_at TEXT
   );`,
  // Starting a project (hub 0004): where a setup stands, the confirmed setup with its steps, the hub's settings.
  `ALTER TABLE projects ADD COLUMN setup TEXT NOT NULL DEFAULT 'ready' CHECK (setup IN ('setting-up', 'creating', 'failed', 'writing-docs', 'ready'));
   ALTER TABLE projects ADD COLUMN local_only INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE project_setups (
     project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
     kind TEXT NOT NULL DEFAULT 'create' CHECK (kind IN ('create', 'publish')),
     seed_commit TEXT NOT NULL,
     card TEXT,
     github TEXT,
     steps TEXT NOT NULL DEFAULT '[]',
     created TEXT NOT NULL DEFAULT '[]',
     started_at TEXT,
     finished_at TEXT
   );
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
];

/** How long a phone's pairing code works (hub 0002 decision 2). */
export const PAIRING_LIFETIME_MS = 10 * 60_000;

export type DeviceKind = "pc" | "phone";

export interface DeviceRow {
  id: number;
  personId: number;
  kind: DeviceKind;
  name: string | null;
  push: { endpoint: string; keys: { p256dh: string; auth: string } } | null;
  lastSeen: string | null;
}

const toDevice = (r: Row): DeviceRow => ({
  id: Number(r.id),
  personId: Number(r.person_id),
  kind: r.kind as DeviceKind,
  name: (r.name as string | null) ?? null,
  push: r.push ? (JSON.parse(String(r.push)) as DeviceRow["push"]) : null,
  lastSeen: (r.last_seen as string | null) ?? null,
});

export class HubError extends Error {
  constructor(
    readonly code: "bad_message" | "not_allowed" | "not_found" | "conflict",
    message: string,
  ) {
    super(message);
  }
}

export interface Person {
  id: number;
  name: string;
  hubOwner: boolean;
  device: string | null;
  lastSeen: string | null;
}

export interface Project {
  id: string;
  name: string;
  root: string;
  dataDir: string;
  idleMinutes: number;
  alwaysOn: boolean;
  settings: Settings;
  /** "ready" once its docs are filled in (or at once, for an added project). */
  setup: SetupState | "ready";
  /** Started here without GitHub: no remote yet (hub 0004 decision 6). */
  localOnly: boolean;
}

/** A started project's confirmed setup and the creation's (or a later publishing's) steps. */
export interface SetupRow {
  kind: "create" | "publish";
  /** The commit the hub made at the start: cancelling deletes the folder only if nothing else is in it. */
  seedCommit: string;
  card: SetupCard | null;
  github: GithubChoice | null;
  steps: SetupStep[];
  /** Repositories the hub itself made on GitHub ("account/name"). */
  created: string[];
  startedAt: string | null;
  finishedAt: string | null;
}

type Row = Record<string, unknown>;
type ProjectRole = "developer" | "owner";

const toPerson = (r: Row): Person => ({
  id: Number(r.id),
  name: String(r.name),
  hubOwner: Number(r.is_owner) === 1,
  device: (r.device_name as string | null) ?? null,
  lastSeen: (r.last_seen as string | null) ?? null,
});

const toProject = (r: Row): Project => ({
  id: String(r.id),
  name: String(r.name),
  root: String(r.root),
  dataDir: String(r.data_dir),
  idleMinutes: Number(r.idle_minutes),
  alwaysOn: Number(r.always_on) === 1,
  settings: ProjectSettings.parse(JSON.parse(String(r.settings))),
  setup: String(r.setup) as Project["setup"],
  localOnly: Number(r.local_only) === 1,
});

/** A project's id from its name: lower case, dashes (hub 0001 decision 10). */
export function slug(name: string): string {
  const s = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return s || "project";
}

export class HubStore {
  readonly db: DatabaseSync;

  constructor(file: string) {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
    this.db.exec("CREATE TABLE IF NOT EXISTS migrations (n INTEGER PRIMARY KEY)");
    const done = new Set((this.db.prepare("SELECT n FROM migrations").all() as Row[]).map((r) => Number(r.n)));
    MIGRATIONS.forEach((sql, i) => {
      if (done.has(i + 1)) return;
      this.transaction(() => {
        this.db.exec(sql);
        this.db.prepare("INSERT INTO migrations (n) VALUES (?)").run(i + 1);
      });
    });
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  // ---- people and invites -----------------------------------------------------

  people(): Person[] {
    return (this.db.prepare("SELECT * FROM people WHERE removed_at IS NULL ORDER BY id").all() as Row[]).map(toPerson);
  }

  person(id: number): Person | null {
    const r = this.db.prepare("SELECT * FROM people WHERE id = ? AND removed_at IS NULL").get(id) as Row | undefined;
    return r ? toPerson(r) : null;
  }

  hubOwner(): Person | null {
    const r = this.db.prepare("SELECT * FROM people WHERE is_owner = 1 AND removed_at IS NULL ORDER BY id LIMIT 1").get() as Row | undefined;
    return r ? toPerson(r) : null;
  }

  /** Who a token belongs to; a token replaced by a newer device is told apart from an unknown one. */
  personByToken(token: string): { person: Person; device: DeviceRow } | { replaced: true } | null {
    const h = hash(token);
    const d = this.db.prepare("SELECT * FROM devices WHERE token_hash = ?").get(h) as Row | undefined;
    const r = d ? (this.db.prepare("SELECT * FROM people WHERE id = ? AND removed_at IS NULL").get(Number(d.person_id)) as Row | undefined) : undefined;
    if (d && r) return { person: toPerson(r), device: toDevice(d) };
    return this.db.prepare("SELECT 1 FROM people WHERE replaced_token_hash = ?").get(h) ? { replaced: true } : null;
  }

  /** A person's signed-in devices: their PC and their phone (hub 0002 decision 1). */
  devices(personId: number): DeviceRow[] {
    return (this.db.prepare("SELECT * FROM devices WHERE person_id = ? ORDER BY kind").all(personId) as Row[]).map(toDevice);
  }

  device(personId: number, kind: DeviceKind): DeviceRow | null {
    const r = this.db.prepare("SELECT * FROM devices WHERE person_id = ? AND kind = ?").get(personId, kind) as Row | undefined;
    return r ? toDevice(r) : null;
  }

  /** Puts a token on the person's PC or phone sign-in, replacing the one it had. */
  private setDevice(personId: number, kind: DeviceKind, token: string, name: string | null, now: Date): void {
    const old = this.device(personId, kind);
    if (old && kind === "pc") {
      const h = this.db.prepare("SELECT token_hash FROM devices WHERE id = ?").get(old.id) as Row;
      this.db.prepare("UPDATE people SET replaced_token_hash = ? WHERE id = ?").run(String(h.token_hash), personId);
    }
    this.db.prepare("DELETE FROM devices WHERE person_id = ? AND kind = ?").run(personId, kind);
    this.db.prepare("INSERT INTO devices (person_id, kind, token_hash, name, created_at) VALUES (?, ?, ?, ?, ?)").run(personId, kind, hash(token), name, now.toISOString());
  }

  /** A pairing code for the person's phone: single use, 10 minutes (hub 0002 decision 2). */
  createPairing(personId: number, now: Date): { code: string; expiresAt: string } {
    if (!this.person(personId)) throw new HubError("not_found", `no person ${personId}`);
    const code = newInviteCode();
    const expiresAt = new Date(now.getTime() + PAIRING_LIFETIME_MS).toISOString();
    this.db.prepare("INSERT INTO pairing_codes (code_hash, person_id, created_at, expires_at) VALUES (?, ?, ?, ?)").run(hash(normalizeCode(code)), personId, now.toISOString(), expiresAt);
    return { code, expiresAt };
  }

  /** A phone pairs: its own sign-in, replacing the person's old phone (hub 0002 decision 2). */
  redeemPairing(code: string, name: string, now: Date): { ok: true; person: Person; token: string; replacedPhone: boolean } | { ok: false; reason: "bad_code" | "expired_code"; message: string } {
    return this.transaction(() => {
      const r = this.db.prepare("SELECT * FROM pairing_codes WHERE code_hash = ?").get(hash(normalizeCode(code))) as Row | undefined;
      if (!r || r.used_at != null) return { ok: false as const, reason: "bad_code" as const, message: "unknown or already used pairing code; make a new one in the PC app" };
      if (String(r.expires_at) < now.toISOString()) return { ok: false as const, reason: "expired_code" as const, message: "this pairing code has expired; make a new one in the PC app" };
      const person = this.person(Number(r.person_id));
      if (!person) return { ok: false as const, reason: "bad_code" as const, message: "this person is no longer at the hub" };
      const replacedPhone = !!this.device(person.id, "phone");
      const token = newToken();
      this.setDevice(person.id, "phone", token, name, now);
      this.db.prepare("UPDATE pairing_codes SET used_at = ? WHERE code_hash = ?").run(now.toISOString(), String(r.code_hash));
      return { ok: true as const, person, token, replacedPhone };
    });
  }

  /** Signs out one device (hub 0002 decision 1); its push subscription goes with it. */
  revokeDevice(personId: number, kind: DeviceKind): boolean {
    return Number(this.db.prepare("DELETE FROM devices WHERE person_id = ? AND kind = ?").run(personId, kind).changes) > 0;
  }

  setPush(deviceId: number, push: DeviceRow["push"]): void {
    this.db.prepare("UPDATE devices SET push = ? WHERE id = ?").run(push ? JSON.stringify(push) : null, deviceId);
  }

  touchDevice(deviceId: number, now: Date): void {
    this.db.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").run(now.toISOString(), deviceId);
  }

  /**
   * An invite for a name (with the projects it grants). For a name that's already a person it is
   * a new device: joining replaces their token (decision 7).
   */
  createInvite(spec: { name: string; grants?: z.infer<typeof Grant>[]; hubOwner?: boolean }, now: Date): { code: string; expiresAt: string } {
    const name = spec.name.trim();
    if (!name) throw new HubError("bad_message", "give a name");
    for (const g of spec.grants ?? []) if (!this.project(g.projectId)) throw new HubError("not_found", `no project ${g.projectId}`);
    const code = newInviteCode();
    const expiresAt = new Date(now.getTime() + INVITE_LIFETIME_MS).toISOString();
    this.db
      .prepare("INSERT INTO invites (code_hash, name, is_owner, grants, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(hash(normalizeCode(code)), name, spec.hubOwner ? 1 : 0, JSON.stringify(spec.grants ?? []), now.toISOString(), expiresAt);
    return { code, expiresAt };
  }

  redeemInvite(code: string, device: string, now: Date): { ok: true; person: Person; token: string; newDevice: boolean } | { ok: false; reason: "bad_code" | "expired_code"; message: string } {
    return this.transaction(() => {
      const inv = this.db.prepare("SELECT * FROM invites WHERE code_hash = ?").get(hash(normalizeCode(code))) as Row | undefined;
      if (!inv || inv.used_by != null) return { ok: false as const, reason: "bad_code" as const, message: "unknown or already used invite code" };
      if (String(inv.expires_at) < now.toISOString()) return { ok: false as const, reason: "expired_code" as const, message: "this invite code has expired; ask for a new one" };
      const token = newToken();
      const existing = this.db.prepare("SELECT * FROM people WHERE name = ? AND removed_at IS NULL").get(String(inv.name)) as Row | undefined;
      let personId: number;
      if (existing) {
        personId = Number(existing.id);
        this.db.prepare("UPDATE people SET device_name = ? WHERE id = ?").run(device, personId);
      } else {
        const res = this.db
          .prepare("INSERT INTO people (name, is_owner, device_name, joined_at) VALUES (?, ?, ?, ?)")
          .run(String(inv.name), Number(inv.is_owner), device, now.toISOString());
        personId = Number(res.lastInsertRowid);
      }
      // An invite signs in a PC (a phone pairs from the PC app instead, hub 0002 decision 3 of product 0005).
      this.setDevice(personId, "pc", token, device, now);
      for (const g of JSON.parse(String(inv.grants)) as { projectId: string; role: ProjectRole }[]) {
        if (this.project(g.projectId)) this.setAccess(personId, g.projectId, g.role);
      }
      this.db.prepare("UPDATE invites SET used_by = ? WHERE id = ?").run(personId, Number(inv.id));
      return { ok: true as const, person: this.person(personId)!, token, newDevice: !!existing };
    });
  }

  touch(personId: number, now: Date): void {
    this.db.prepare("UPDATE people SET last_seen = ? WHERE id = ?").run(now.toISOString(), personId);
  }

  /** Signs out their device: they need a new invite to come back (decision 11). */
  revoke(personId: number): void {
    const p = this.person(personId);
    if (!p) throw new HubError("not_found", `no person ${personId}`);
    this.db.prepare("UPDATE people SET replaced_token_hash = NULL WHERE id = ?").run(personId);
    this.db.prepare("DELETE FROM devices WHERE person_id = ?").run(personId);
  }

  remove(personId: number): void {
    const p = this.person(personId);
    if (!p) throw new HubError("not_found", `no person ${personId}`);
    if (p.hubOwner) throw new HubError("not_allowed", "the hub owner can't be removed");
    this.transaction(() => {
      this.db.prepare("DELETE FROM access WHERE person_id = ?").run(personId);
      this.db.prepare("UPDATE people SET removed_at = ?, token_hash = NULL, replaced_token_hash = NULL WHERE id = ?").run(new Date().toISOString(), personId);
      this.db.prepare("DELETE FROM devices WHERE person_id = ?").run(personId);
      this.db.prepare("DELETE FROM pairing_codes WHERE person_id = ?").run(personId);
    });
  }

  /** Adopting a host (hub 0001 decision 6): its people keep their token hashes. */
  importPerson(p: { name: string; hubOwner: boolean; tokenHash: string | null; lastSeen: string | null }, now: Date): Person {
    const existing = this.db.prepare("SELECT * FROM people WHERE name = ? AND removed_at IS NULL").get(p.name) as Row | undefined;
    if (existing) return toPerson(existing);
    const res = this.db
      .prepare("INSERT INTO people (name, is_owner, joined_at, last_seen) VALUES (?, ?, ?, ?)")
      .run(p.name, p.hubOwner ? 1 : 0, now.toISOString(), p.lastSeen);
    const id = Number(res.lastInsertRowid);
    if (p.tokenHash) {
      this.db.prepare("INSERT INTO devices (person_id, kind, token_hash, created_at, last_seen) VALUES (?, 'pc', ?, ?, ?)").run(id, p.tokenHash, now.toISOString(), p.lastSeen);
    }
    return this.person(id)!;
  }

  // ---- projects -----------------------------------------------------------------

  projects(): Project[] {
    return (this.db.prepare("SELECT * FROM projects WHERE removed_at IS NULL ORDER BY created_at, id").all() as Row[]).map(toProject);
  }

  project(id: string): Project | null {
    const r = this.db.prepare("SELECT * FROM projects WHERE id = ? AND removed_at IS NULL").get(id) as Row | undefined;
    return r ? toProject(r) : null;
  }

  /** A free id for a name: its slug, with -2, -3… if taken (also by a removed project, whose data stays). */
  freeId(name: string): string {
    const base = slug(name);
    for (let n = 1; ; n++) {
      const id = n === 1 ? base : `${base}-${n}`;
      if (!this.db.prepare("SELECT 1 FROM projects WHERE id = ?").get(id)) return id;
    }
  }

  addProject(p: { id: string; name: string; root: string; dataDir: string }, now: Date): Project {
    if (this.db.prepare("SELECT 1 FROM projects WHERE root = ? COLLATE NOCASE AND removed_at IS NULL").get(p.root)) {
      throw new HubError("conflict", `a project with the folder ${p.root} is already there`);
    }
    this.db.prepare("INSERT INTO projects (id, name, root, data_dir, settings, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(p.id, p.name, p.root, p.dataDir, JSON.stringify({ builder: true }), now.toISOString());
    return this.project(p.id)!;
  }

  updateProject(id: string, u: { idleMinutes?: number; alwaysOn?: boolean; settings?: Settings }): Project {
    const p = this.project(id);
    if (!p) throw new HubError("not_found", `no project ${id}`);
    this.db
      .prepare("UPDATE projects SET idle_minutes = ?, always_on = ?, settings = ? WHERE id = ?")
      .run(u.idleMinutes ?? p.idleMinutes, (u.alwaysOn ?? p.alwaysOn) ? 1 : 0, JSON.stringify(u.settings ?? p.settings), id);
    return this.project(id)!;
  }

  /** Removed from the hub; its data folder stays on disk (decision 11). */
  removeProject(id: string): void {
    if (!this.project(id)) throw new HubError("not_found", `no project ${id}`);
    this.transaction(() => {
      this.db.prepare("DELETE FROM access WHERE project_id = ?").run(id);
      this.db.prepare("UPDATE projects SET removed_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    });
  }

  // ---- starting projects (hub 0004) -------------------------------------------------

  setSetup(id: string, setup: Project["setup"], localOnly?: boolean): Project {
    this.db.prepare("UPDATE projects SET setup = ?, local_only = COALESCE(?, local_only) WHERE id = ?").run(setup, localOnly === undefined ? null : localOnly ? 1 : 0, id);
    const p = this.project(id);
    if (!p) throw new HubError("not_found", `no project ${id}`);
    return p;
  }

  setupOf(projectId: string): SetupRow | null {
    const r = this.db.prepare("SELECT * FROM project_setups WHERE project_id = ?").get(projectId) as Row | undefined;
    if (!r) return null;
    return {
      kind: r.kind as SetupRow["kind"],
      seedCommit: String(r.seed_commit),
      card: r.card ? (JSON.parse(String(r.card)) as SetupCard) : null,
      github: r.github ? (JSON.parse(String(r.github)) as GithubChoice) : null,
      steps: JSON.parse(String(r.steps)) as SetupStep[],
      created: JSON.parse(String(r.created)) as string[],
      startedAt: (r.started_at as string | null) ?? null,
      finishedAt: (r.finished_at as string | null) ?? null,
    };
  }

  saveSetup(projectId: string, s: SetupRow): void {
    this.db
      .prepare(
        `INSERT INTO project_setups (project_id, kind, seed_commit, card, github, steps, created, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET kind = excluded.kind, card = excluded.card, github = excluded.github, steps = excluded.steps,
           created = excluded.created, started_at = excluded.started_at, finished_at = excluded.finished_at`,
      )
      .run(projectId, s.kind, s.seedCommit, s.card ? JSON.stringify(s.card) : null, s.github ? JSON.stringify(s.github) : null, JSON.stringify(s.steps), JSON.stringify(s.created), s.startedAt, s.finishedAt);
  }

  /** A cancelled setup leaves nothing, so its name and id are free again (decision 9). */
  forgetProject(id: string): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM project_setups WHERE project_id = ?").run(id);
      this.db.prepare("DELETE FROM access WHERE project_id = ?").run(id);
      this.db.prepare("DELETE FROM usage WHERE project_id = ?").run(id);
      this.db.prepare("DELETE FROM projects WHERE id = ?").run(id);
    });
  }

  setting(key: string): string | null {
    const r = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as Row | undefined;
    return r ? String(r.value) : null;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  // ---- access ---------------------------------------------------------------------

  /** A person's role on a project: the hub owner owns every project (product 0004 decision 6). */
  roleOn(personId: number, projectId: string): ProjectRole | null {
    const p = this.person(personId);
    if (!p || !this.project(projectId)) return null;
    if (p.hubOwner) return "owner";
    if (this.project(projectId)!.setup !== "ready") return null; // only the hub owner until it's set up (product 0008 decision 11)
    const r = this.db.prepare("SELECT role FROM access WHERE person_id = ? AND project_id = ?").get(personId, projectId) as Row | undefined;
    return r ? (r.role as ProjectRole) : null;
  }

  setAccess(personId: number, projectId: string, role: ProjectRole | null): void {
    const p = this.person(personId);
    if (!p) throw new HubError("not_found", `no person ${personId}`);
    if (!this.project(projectId)) throw new HubError("not_found", `no project ${projectId}`);
    if (p.hubOwner) throw new HubError("not_allowed", "the hub owner has every project");
    if (role === null) this.db.prepare("DELETE FROM access WHERE person_id = ? AND project_id = ?").run(personId, projectId);
    else this.db.prepare("INSERT INTO access (person_id, project_id, role) VALUES (?, ?, ?) ON CONFLICT (person_id, project_id) DO UPDATE SET role = excluded.role").run(personId, projectId, role);
  }

  access(): { personId: number; projectId: string; role: ProjectRole }[] {
    return (this.db.prepare("SELECT a.* FROM access a JOIN projects p ON p.id = a.project_id WHERE p.removed_at IS NULL ORDER BY person_id, project_id").all() as Row[]).map((r) => ({
      personId: Number(r.person_id),
      projectId: String(r.project_id),
      role: r.role as ProjectRole,
    }));
  }

  /** The projects a person may open, with their role. */
  projectsOf(personId: number): { project: Project; role: ProjectRole }[] {
    return this.projects()
      .map((project) => ({ project, role: this.roleOn(personId, project.id) }))
      .filter((x): x is { project: Project; role: ProjectRole } => x.role !== null);
  }

  // ---- usage and activity --------------------------------------------------------

  addUsage(projectId: string, u: { tokensIn: number; tokensOut: number; cost: number }, now: Date): void {
    const day = now.toISOString().slice(0, 10);
    this.db
      .prepare(
        `INSERT INTO usage (project_id, day, tokens_in, tokens_out, cost) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (project_id, day) DO UPDATE SET tokens_in = tokens_in + excluded.tokens_in, tokens_out = tokens_out + excluded.tokens_out, cost = cost + excluded.cost`,
      )
      .run(projectId, day, u.tokensIn, u.tokensOut, u.cost);
  }

  usage(days: number, now: Date): { projectId: string; day: string; tokensIn: number; tokensOut: number; cost: number }[] {
    const since = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
    return (this.db.prepare("SELECT * FROM usage WHERE day >= ? ORDER BY day, project_id").all(since) as Row[]).map((r) => ({
      projectId: String(r.project_id),
      day: String(r.day),
      tokensIn: Number(r.tokens_in),
      tokensOut: Number(r.tokens_out),
      cost: Number(r.cost),
    }));
  }

  log(kind: string, text: string, ids: { personId?: number | null; projectId?: string | null } = {}, now: Date = new Date()): void {
    this.db.prepare("INSERT INTO activity (at, kind, person_id, project_id, text) VALUES (?, ?, ?, ?, ?)").run(now.toISOString(), kind, ids.personId ?? null, ids.projectId ?? null, text.slice(0, 1000));
  }

  activity(limit: number): { at: string; kind: string; person: string | null; projectId: string | null; text: string }[] {
    return (
      this.db
        .prepare("SELECT a.*, p.name AS person_name FROM activity a LEFT JOIN people p ON p.id = a.person_id ORDER BY a.id DESC LIMIT ?")
        .all(limit) as Row[]
    ).map((r) => ({
      at: String(r.at),
      kind: String(r.kind),
      person: (r.person_name as string | null) ?? null,
      projectId: (r.project_id as string | null) ?? null,
      text: String(r.text),
    }));
  }
}
