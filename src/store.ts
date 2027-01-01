// The hub's store (hub 0001 decision 9): people (one token each, decision 7), invites with the
// projects they grant, projects and their settings, access per person and project, usage per
// project and day, and the activity log. SQLite with numbered migrations, like the host's.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hash, INVITE_LIFETIME_MS, newInviteCode, newToken, normalizeCode } from "@huddle/host/dist/store.js";
import { ProjectSettings, type Grant, type ProjectSettings as Settings } from "@huddle/protocol";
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
];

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
  personByToken(token: string): { person: Person } | { replaced: true } | null {
    const h = hash(token);
    const r = this.db.prepare("SELECT * FROM people WHERE token_hash = ? AND removed_at IS NULL").get(h) as Row | undefined;
    if (r) return { person: toPerson(r) };
    return this.db.prepare("SELECT 1 FROM people WHERE replaced_token_hash = ?").get(h) ? { replaced: true } : null;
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
        this.db.prepare("UPDATE people SET replaced_token_hash = token_hash, token_hash = ?, device_name = ? WHERE id = ?").run(hash(token), device, personId);
      } else {
        const res = this.db
          .prepare("INSERT INTO people (name, is_owner, token_hash, device_name, joined_at) VALUES (?, ?, ?, ?, ?)")
          .run(String(inv.name), Number(inv.is_owner), hash(token), device, now.toISOString());
        personId = Number(res.lastInsertRowid);
      }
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
    this.db.prepare("UPDATE people SET replaced_token_hash = NULL, token_hash = NULL WHERE id = ?").run(personId);
  }

  remove(personId: number): void {
    const p = this.person(personId);
    if (!p) throw new HubError("not_found", `no person ${personId}`);
    if (p.hubOwner) throw new HubError("not_allowed", "the hub owner can't be removed");
    this.transaction(() => {
      this.db.prepare("DELETE FROM access WHERE person_id = ?").run(personId);
      this.db.prepare("UPDATE people SET removed_at = ?, token_hash = NULL, replaced_token_hash = NULL WHERE id = ?").run(new Date().toISOString(), personId);
    });
  }

  /** Adopting a host (hub 0001 decision 6): its people keep their token hashes. */
  importPerson(p: { name: string; hubOwner: boolean; tokenHash: string | null; lastSeen: string | null }, now: Date): Person {
    const existing = this.db.prepare("SELECT * FROM people WHERE name = ? AND removed_at IS NULL").get(p.name) as Row | undefined;
    if (existing) return toPerson(existing);
    const res = this.db
      .prepare("INSERT INTO people (name, is_owner, token_hash, joined_at, last_seen) VALUES (?, ?, ?, ?, ?)")
      .run(p.name, p.hubOwner ? 1 : 0, p.tokenHash, now.toISOString(), p.lastSeen);
    return this.person(Number(res.lastInsertRowid))!;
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

  // ---- access ---------------------------------------------------------------------

  /** A person's role on a project: the hub owner owns every project (product 0004 decision 6). */
  roleOn(personId: number, projectId: string): ProjectRole | null {
    const p = this.person(personId);
    if (!p || !this.project(projectId)) return null;
    if (p.hubOwner) return "owner";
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
