// The hub (product 0004, hub 0001): one address and port for every project. It signs people in
// (one token each, decision 7), shows each person the projects they may open, wakes a project's
// host on demand and forwards /p/<id>/… to it with a signed pass (decisions 2, 3, 8), stops idle
// hosts, pauses every lead when one hits the usage limit, serves the desktop app, and gives the
// hub owner projects, people, access, usage and activity (decision 11).
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve } from "node:path";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { AppReleases } from "@huddle/host/dist/apps.js";
import { silentLogger, type Logger } from "@huddle/host/dist/log.js";
import { isAllowedRemote, isLoopback, sameAddress } from "@huddle/host/dist/net.js";
import { dataDirFor } from "@huddle/host/dist/paths.js";
import type { Developer } from "@huddle/host/dist/store.js";
import {
  checkVersion,
  newId,
  parseHubClientMessage,
  PASS_LIFETIME_MS,
  PROTOCOL_VERSION,
  signPass,
  type GithubChoice,
  type HostSetup,
  type HubClientMessage,
  type HubMessage,
  type DeviceInfo,
  type HubView,
  type PhonesSetup,
  type ProjectCard,
  type SetupCard,
  type WithoutId,
} from "@huddle/protocol";
import { ProjectProcess, type ProcessOptions } from "./processes.js";
import { forwardHttp as forwardHttpTo, forwardUpgrade as forwardUpgradeTo } from "./proxy.js";
import { starterHuddleJson } from "./starter.js";
import { ProjectStarter, type GhRunner } from "./starting.js";
import { Push, type PushPayload, type PushSender } from "./push.js";
import { HubError, HubStore, type DeviceKind, type DeviceRow, type Person, type Project } from "./store.js";
import { detectPhones } from "./tailscale.js";

export interface HubOptions {
  store: HubStore;
  /** The hub's data folder: the app's builds go in app/. */
  dataDir: string;
  listen: { host: string; port: number }[];
  /** huddle-host's cli.js (the same build the hub runs with). */
  hostCli: string;
  /** Run each project's Claude lead and builder (off in tests). */
  lead: boolean;
  log?: Logger;
  now?: () => Date;
  helloTimeoutMs?: number;
  heartbeatMs?: number;
  idleCheckMs?: number;
  maxFailedJoins?: number;
  pushDelayMs?: number;
  readyTimeoutMs?: number;
  /** Environment for the host processes (tests). */
  hostEnv?: NodeJS.ProcessEnv;
  appWatchMs?: number;
  /** Makes a project's process (tests: an in-process host). */
  processFactory?: (project: Project, opts: ProcessOptions) => ProjectProcess;
  /** Whether a connection comes from the hub's own computer (tests); default: loopback or a listen address. */
  isLocal?: (remote: string, person: Person) => boolean;
  /** Phones' HTTPS setup (tests); default: asked of Tailscale (hub 0002 decision 6). */
  phones?: PhonesSetup;
  /** The .ts.net name to use instead of asking Tailscale (`--https-name`). */
  httpsName?: string;
  /** Sends a push (tests); default: Web Push with the hub's keys (hub 0002 decision 4). */
  pushSender?: PushSender;
  /** The least time between two "new questions" pushes to one person (hub 0002 decision 7). */
  questionsPushGapMs?: number;
  /** Runs gh, and where its repositories are (tests: a fake and a folder; hub 0004). */
  gh?: GhRunner;
  githubBase?: string;
  /** How long the lead may write a new project's docs before "Open anyway" is offered. */
  stuckAfterMs?: number;
}

interface Conn {
  ws: WebSocket;
  remote: string;
  person: Person | null;
  /** The PC or phone sign-in it came in on (hub 0002 decision 1). */
  device: DeviceRow | null;
  helloTimer: NodeJS.Timeout | null;
  alive: boolean;
  /** The cards last sent, to push only changes. */
  lastCards: string;
  /** The app's protocol version: before 2.3 it can't show a project being set up (host 0010 decision 16). */
  version: string;
}

export class Hub {
  readonly store: HubStore;
  readonly apps: AppReleases;
  private readonly log: Logger;
  private readonly now: () => Date;
  private readonly key = randomBytes(32);
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  private readonly servers: Server[] = [];
  private readonly conns = new Set<Conn>();
  private readonly online = new Map<number, Conn>();
  private readonly processes = new Map<string, ProjectProcess>();
  private readonly failedJoins = new Map<string, number[]>();
  private addresses: string[] = [];
  private paused: { reason: string; until: number } | null = null;
  private resumeTimer: NodeJS.Timeout | null = null;
  private pushTimer: NodeJS.Timeout | null = null;
  private timers: NodeJS.Timeout[] = [];
  private stopping = false;
  private phones: PhonesSetup = { url: null, ready: false, hint: null };
  private push: Push | null = null;
  private pushSender: PushSender | null = null;
  /** Single-use tickets for browsers' WebSockets to a project (they can't send an Authorization header). */
  private readonly tickets = new Map<string, { personId: number; kind: DeviceKind; exp: number }>();
  /** Per person: when they last got a "new questions" push, and the counts it was about. */
  private readonly questionPushes = new Map<number, number>();
  private readonly lastWaiting = new Map<string, number>();
  private readonly starter: ProjectStarter;

  constructor(private readonly opts: HubOptions) {
    this.store = opts.store;
    this.log = opts.log ?? silentLogger;
    this.now = opts.now ?? (() => new Date());
    this.apps = new AppReleases(join(opts.dataDir, "app"), opts.appWatchMs ? { watchMs: opts.appWatchMs } : {});
    this.starter = new ProjectStarter({
      store: this.store,
      changed: () => this.schedulePush(),
      log: (level, text) => this.log(level, text),
      now: this.now,
      ...(opts.gh ? { gh: opts.gh } : {}),
      ...(opts.githubBase ? { githubBase: opts.githubBase } : {}),
    });
    if (opts.phones) this.phones = opts.phones;
    if (opts.pushSender) this.pushSender = opts.pushSender;
    else {
      this.push = new Push(opts.dataDir, () => this.phones.url ?? "https://huddle.invalid", this.log);
      this.pushSender = this.push.send;
    }
  }

  /** The hub's Web Push public key for phones (hub 0002 decision 4). */
  get pushKey(): string | null {
    return this.push?.publicKey ?? (this.opts.pushSender ? "test-key" : null);
  }

  // ---- lifecycle --------------------------------------------------------------

  async start(): Promise<{ host: string; port: number }[]> {
    this.starter.recover();
    for (const p of this.store.projects()) this.processFor(p);
    const bound: { host: string; port: number }[] = [];
    for (const { host, port } of this.opts.listen) {
      const server = createServer((req, res) => this.http(req, res));
      server.on("upgrade", (req, socket, head) => this.upgrade(req, socket, head));
      await new Promise<void>((ok, fail) => {
        server.once("error", fail);
        server.listen(port, host, () => ok());
      });
      this.servers.push(server);
      const a = server.address() as AddressInfo;
      bound.push({ host, port: a.port });
      this.log("info", `hub listening on http://${host}:${a.port}`);
    }
    this.addresses = bound.map((b) => b.host);
    this.timers.push(setInterval(() => this.beat(), this.opts.heartbeatMs ?? 30_000));
    this.timers.push(setInterval(() => this.idleCheck(), this.opts.idleCheckMs ?? 60_000));
    this.apps.watch((version) => {
      this.log("info", `desktop app ${version} published`);
      for (const c of this.online.values()) this.send(c, { type: "app.available", version });
    });
    // Phones: the HTTPS address and whether Tailscale forwards it (hub 0002 decision 6).
    if (!this.opts.phones) {
      const port = bound.find((b) => isLoopback(b.host))?.port ?? bound[0]?.port ?? 7420;
      const check = async () => {
        const before = JSON.stringify(this.phones);
        this.phones = await detectPhones(port, this.opts.httpsName);
        if (JSON.stringify(this.phones) !== before) {
          this.log("info", this.phones.ready ? `phones: ready at ${this.phones.url}` : `phones: not ready (${this.phones.hint})`);
          this.schedulePush();
        }
      };
      void check();
      this.timers.push(setInterval(() => void check(), 5 * 60_000));
    }
    // Always-on projects start with the hub (product 0004 decision 5).
    for (const proc of this.processes.values()) if (proc.project.alwaysOn || proc.project.setup === "writing-docs") this.wake(proc, true).catch(() => {});
    return bound;
  }

  /** Closes every connection and stops every host carefully (host 0007 decision 1). */
  async stop(): Promise<void> {
    this.stopping = true;
    await this.starter.stop();
    for (const t of this.timers) clearInterval(t);
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.apps.stop();
    for (const c of this.conns) c.ws.close(1001, "the hub is stopping");
    await Promise.all([...this.processes.values()].map((p) => p.stop()));
    await Promise.all(this.servers.map((s) => new Promise<void>((ok) => s.close(() => ok()))));
    this.servers.length = 0;
  }

  /** Ends every host now (a second Ctrl+C). */
  kill(): void {
    for (const p of this.processes.values()) p.kill();
  }

  process(projectId: string): ProjectProcess | undefined {
    return this.processes.get(projectId);
  }

  // ---- processes --------------------------------------------------------------

  private processFor(project: Project): ProjectProcess {
    let proc = this.processes.get(project.id);
    if (proc) {
      proc.project = project;
      return proc;
    }
    const popts: ProcessOptions = { hostCli: this.opts.hostCli, key: this.key, lead: this.opts.lead, env: this.opts.hostEnv, readyTimeoutMs: this.opts.readyTimeoutMs, setupFor: (p) => this.setupFor(p) };
    proc = this.opts.processFactory ? this.opts.processFactory(project, popts) : new ProjectProcess(project, popts);
    let lastState = proc.state;
    proc.on("changed", () => {
      if (proc.state !== lastState) {
        const from = lastState;
        lastState = proc.state;
        if (proc.state === "running") this.store.log("start", `${project.name} started`, { projectId: project.id });
        if (proc.state === "asleep" && from === "stopping") this.store.log("stop", `${project.name} stopped`, { projectId: project.id });
        if (proc.state === "failed") this.store.log("failed", `${project.name} failed: ${(proc.error ?? "").split("\n")[0]}`, { projectId: project.id });
        if (proc.state === "running" && this.paused) proc.pause(this.paused.reason, this.paused.until);
      }
      this.schedulePush();
    });
    proc.on("setup", (m) => (m.type === "setup.confirmed" ? this.confirmed(project.id, m.card, m.github) : this.setupDone(project.id, "the lead filled in its docs")));
    proc.on("usage", (u) => this.store.project(project.id) && this.store.addUsage(project.id, u, this.now()));
    proc.on("limit", (reason, until) => this.pauseAll(project.id, reason, until));
    proc.on("notify", (m) => {
      for (const hubId of m.hubIds) {
        // A connected app shows "built" and "stopped" itself, as a tray notice on the PC (hub 0003 decision 2).
        const conn = this.online.get(hubId);
        if ((m.kind === "built" || m.kind === "stopped") && conn) {
          this.send(conn, { type: "hub.notice", projectId: project.id, kind: m.kind, text: m.text });
          continue;
        }
        // PC work always; approvals and planning only when they aren't connected anywhere (hub 0002 decision 7).
        if (m.kind !== "pc" && this.online.has(hubId)) continue;
        void this.pushTo(hubId, { title: project.name, body: m.text, kind: m.kind, projectId: project.id, ...(m.topicId ? { topicId: m.topicId } : {}) });
      }
    });
    proc.on("changed", () => this.questionsPush(project, proc));
    proc.on("log", (level, text) => this.log(level, text));
    this.processes.set(project.id, proc);
    return proc;
  }

  private wake(proc: ProjectProcess, byOwner = false): Promise<void> {
    // No host while the folders and repositories are being made (hub 0004).
    const setup = this.store.project(proc.project.id)?.setup;
    if (setup === "creating" || setup === "failed" || this.starter.isRunning(proc.project.id)) return Promise.reject(new Error(`${proc.project.name} is being created; it opens when that's done`));
    return proc.ensureRunning(byOwner).catch((e: Error) => {
      this.log("warn", e.message);
      throw e;
    });
  }

  // ---- starting projects (product 0008, hub 0004) ------------------------------

  private setupFor(p: Project): HostSetup | undefined {
    const project = this.store.project(p.id);
    if (project?.setup === "setting-up") return { name: project.name, phase: "discuss" };
    if (project?.setup === "writing-docs") return { name: project.name, phase: "write", github: this.store.setupOf(project.id)?.github ?? null };
    return undefined;
  }

  /** The owner confirmed the setup card in the project's own conversation. A second one is ignored. */
  private confirmed(projectId: string, card: SetupCard, github: GithubChoice | null): void {
    if (this.store.project(projectId)?.setup !== "setting-up") return;
    try {
      this.create(projectId, card, github);
    } catch (e) {
      this.log("warn", `couldn't create ${projectId}: ${(e as Error).message}`);
    }
  }

  private create(projectId: string, card: SetupCard, github: GithubChoice | null): void {
    const proc = this.processes.get(projectId)!;
    // Takes the state at once, so nothing else starts; the steps begin when the host has let go of the folder.
    const work = this.starter.create(projectId, card, github, () => proc.stop());
    proc.project = this.store.project(projectId)!;
    this.store.log("project", `creating ${proc.project.name}${github ? ` on GitHub (${github.account}, ${github.visibility})` : ", local only"}`, { projectId });
    this.schedulePush();
    void work.then((ok) => {
      if (this.stopping) return;
      proc.project = this.store.setSetup(projectId, ok ? "writing-docs" : "failed");
      this.store.log("project", ok ? `${proc.project.name} created` : `creating ${proc.project.name} stopped at a step that failed`, { projectId });
      if (ok) void this.wake(proc, true).catch(() => {});
      else this.tellOwners(proc.project, `Creating ${proc.project.name} stopped: a step failed`);
      this.schedulePush();
    });
  }

  private setupDone(projectId: string, how: string): void {
    const proc = this.processes.get(projectId);
    if (!proc || this.store.project(projectId)?.setup !== "writing-docs") return;
    proc.project = this.store.setSetup(projectId, "ready");
    this.store.log("project", `${proc.project.name} is ready: ${how}`, { projectId });
    this.tellOwners(proc.project, `${proc.project.name} is ready`);
    this.schedulePush();
  }

  /** A push to hub owners who aren't connected; a connected app sees it on the card. */
  private tellOwners(project: Project, body: string): void {
    for (const p of this.store.people()) if (p.hubOwner && !this.online.has(p.id)) void this.pushTo(p.id, { title: project.name, body, kind: "planning", projectId: project.id });
  }

  private stuck(project: Project, proc: ProjectProcess): boolean {
    if (project.setup !== "writing-docs") return false;
    const since = this.store.setupOf(project.id)?.finishedAt;
    return this.paused !== null || proc.state === "failed" || (since ? this.now().getTime() - new Date(since).getTime() > (this.opts.stuckAfterMs ?? 10 * 60_000) : false);
  }

  /** The requests that take a while answer when they're done. */
  private later(conn: Conn, replyTo: string, work: Promise<WithoutId<HubMessage>>): void {
    work.then(
      (reply) => {
        this.send(conn, reply);
        this.schedulePush();
      },
      (e: Error) => {
        if (!(e instanceof HubError)) this.log("warn", `hub error: ${e.message}`);
        this.error(conn, replyTo, e instanceof HubError ? e.code : "unavailable", e.message.slice(0, 500));
      },
    );
  }

  private async startProject(person: Person, name: string, root: string, replyTo: string): Promise<WithoutId<HubMessage>> {
    const project = await this.starter.start(name, root);
    this.processFor(project);
    this.store.log("project", `project ${project.name} started (${project.root})`, { personId: person.id, projectId: project.id });
    return { type: "hub.project", replyTo, projectId: project.id };
  }

  private async cancelSetup(person: Person, project: Project, replyTo: string): Promise<WithoutId<HubMessage>> {
    const seed = this.store.setupOf(project.id)?.seedCommit ?? "";
    const clean = await this.starter.untouched(project, seed);
    if (this.store.project(project.id)?.setup !== "setting-up") throw new HubError("conflict", "the setup is already confirmed");
    const proc = this.processFor(project);
    this.store.forgetProject(project.id);
    this.processes.delete(project.id);
    this.store.log("project", `the setup of ${project.name} was cancelled${clean ? "" : `; ${project.root} was kept (it holds other files)`}`, { personId: person.id });
    // The lead may be in the middle of a reply: give it a moment, then end it.
    const patience = setTimeout(() => proc.cutShort(), 20_000);
    void proc.stop().then(async () => {
      clearTimeout(patience);
      await this.starter.deleteFolders(project, clean && (await this.starter.untouched(project, seed)));
    });
    return { type: "hub.setup.cancelled", replyTo, keptFolder: clean ? null : project.root };
  }

  /** One lead hit the usage limit: every lead pauses until it resets (product 0004 decision 17). */
  private pauseAll(fromId: string, reason: string, until: number): void {
    this.paused = { reason, until };
    this.store.log("limit", `usage limit reached in ${fromId}; every lead paused`, { projectId: fromId });
    for (const [id, p] of this.processes) if (id !== fromId && p.state === "running") p.pause(reason, until);
    if (this.resumeTimer) clearTimeout(this.resumeTimer);
    this.resumeTimer = setTimeout(() => {
      this.paused = null;
      this.resumeTimer = null;
      for (const p of this.processes.values()) if (p.state === "running") p.resume();
      this.schedulePush();
    }, Math.max(0, until - Date.now()));
    this.schedulePush();
  }

  /** Stops hosts nobody uses: no one connected, nothing running, idle long enough (decision 5). */
  private idleCheck(): void {
    if (this.store.projects().some((p) => p.setup === "writing-docs")) this.schedulePush(); // "stuck" comes with time
    const now = Date.now();
    for (const p of this.processes.values()) {
      if (p.state !== "running" || p.project.alwaysOn || p.connected.length || p.busy) continue;
      if (now - p.lastActive < p.project.idleMinutes * 60_000) continue;
      this.log("info", `${p.project.name} idle for ${p.project.idleMinutes} minutes; stopping`);
      void p.stop();
    }
  }

  // ---- HTTP -------------------------------------------------------------------

  /** A person from a Bearer or Basic (password = token) header. */
  private personOf(req: IncomingMessage): Person | null {
    return this.tokenOf(req)?.person ?? null;
  }

  private tokenOf(req: IncomingMessage): { person: Person; device: DeviceRow } | null {
    const h = req.headers.authorization;
    if (!h) return null;
    let token: string | null = null;
    const bearer = /^Bearer\s+(\S+)$/i.exec(h);
    if (bearer) token = bearer[1]!;
    const basic = /^Basic\s+(\S+)$/i.exec(h);
    if (basic) {
      const d = Buffer.from(basic[1]!, "base64").toString("utf8");
      token = d.slice(d.indexOf(":") + 1) || null;
    }
    if (!token) return null;
    const found = this.store.personByToken(token);
    return found && "person" in found ? found : null;
  }

  private isLocal(remote: string, person: Person): boolean {
    if (this.opts.isLocal) return this.opts.isLocal(remote, person);
    return isLoopback(remote) || this.addresses.some((a) => sameAddress(a, remote));
  }

  private passFor(person: Person, project: Project, remote: string, kind: DeviceKind = "pc"): string | null {
    const role = this.store.roleOn(person.id, project.id);
    if (!role) return null;
    // A phone is never "on the hub's computer", even though tailscale serve forwards it from localhost.
    const local = kind === "pc" && this.isLocal(remote, person);
    return signPass({ hubId: person.id, name: person.name, role, exp: Date.now() + PASS_LIFETIME_MS, ...(local ? { local: true } : {}), device: kind }, this.key);
  }

  /** A single-use ticket for a browser's WebSocket to a project (60 s). */
  private ticketFor(person: Person, kind: DeviceKind): string {
    const now = Date.now();
    for (const [t, v] of this.tickets) if (v.exp < now) this.tickets.delete(t);
    const t = randomBytes(18).toString("base64url");
    this.tickets.set(t, { personId: person.id, kind, exp: now + PASS_LIFETIME_MS });
    return t;
  }

  /** Who a forwarded request is: an Authorization header, or a browser's ticket in the URL. */
  private requester(req: IncomingMessage): { person: Person; kind: DeviceKind } | null {
    const ticket = new URL(req.url ?? "/", "http://hub").searchParams.get("ticket");
    if (ticket) {
      const t = this.tickets.get(ticket);
      this.tickets.delete(ticket);
      const person = t && t.exp >= Date.now() ? this.store.person(t.personId) : null;
      return person && t ? { person, kind: t.kind } : null;
    }
    const found = this.tokenOf(req);
    return found ? { person: found.person, kind: found.device.kind } : null;
  }

  /** /p/<id>/<rest>, if the URL is one. */
  private projectRoute(url: string | undefined): { project: Project; proc: ProjectProcess; rest: string } | null {
    const u = new URL(url ?? "/", "http://hub");
    const m = /^\/p\/([a-z0-9][a-z0-9-]{0,39})(\/.*)$/.exec(u.pathname);
    if (!m) return null;
    const project = this.store.project(m[1]!);
    if (!project) return null;
    return { project, proc: this.processFor(project), rest: m[2]! + u.search };
  }

  private http(req: IncomingMessage, res: ServerResponse): void {
    const remote = req.socket.remoteAddress ?? "";
    if (!isAllowedRemote(remote)) return void res.writeHead(403).end();
    const authenticate = (token: string): Developer | null => {
      const found = this.store.personByToken(token);
      return found && "person" in found ? ({ id: found.person.id, name: found.person.name } as unknown as Developer) : null;
    };
    if (this.apps.serve(req, res, authenticate, "Huddle")) return;
    if (this.serveMobile(req, res)) return;
    if (new URL(req.url ?? "/", "http://hub").pathname === "/api/cards") {
      // A PC app showing "in use on your phone" asks what waits for it (client 0007 decision 8): no connection taken.
      const who = this.tokenOf(req);
      if (!who) return void res.writeHead(401).end();
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ projects: this.cards(who.person) }));
      return;
    }
    const route = this.projectRoute(req.url);
    if (route && route.rest.startsWith("/git/")) {
      const deny = (code: number, text: string): void => void
        res.writeHead(code, { "Content-Type": "text/plain", ...(code === 401 ? { "WWW-Authenticate": 'Basic realm="Huddle"' } : {}) }).end(text + "\n");
      const who = this.tokenOf(req);
      if (!who) return deny(401, "a valid Huddle token is needed");
      const person = who.person;
      const pass = this.passFor(person, route.project, remote, who.device.kind);
      if (!pass) return deny(403, `no access to ${route.project.name}`);
      this.wake(route.proc).then(
        () => forwardHttpTo(req, res, route.proc.port!, route.rest, pass),
        () => deny(503, `${route.project.name} isn't running`),
      );
      return;
    }
    res.writeHead(404).end();
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const remote = req.socket.remoteAddress ?? "";
    if (!isAllowedRemote(remote)) return void socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    if (this.stopping) return void socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
    const path = new URL(req.url ?? "/", "http://hub").pathname;
    if (path === "/ws") return this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, remote));
    const route = this.projectRoute(req.url);
    if (!route || new URL(route.rest, "http://hub").pathname !== "/ws") return void socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
    const who = this.requester(req);
    if (!who) return void socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
    const pass = this.passFor(who.person, route.project, remote, who.kind);
    if (!pass) return void socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    this.wake(route.proc).then(
      () => forwardUpgradeTo(req, socket, head, route.proc.port!, "/ws", pass),
      () => socket.end("HTTP/1.1 503 Service Unavailable\r\n\r\n"),
    );
  }

  // ---- the app's hub connection -------------------------------------------------

  private accept(ws: WebSocket, remote: string): void {
    const conn: Conn = { ws, remote, person: null, device: null, helloTimer: null, alive: true, lastCards: "", version: "0.0" };
    this.conns.add(conn);
    conn.helloTimer = setTimeout(() => this.refuse(conn, "timeout", "no hello received in time"), this.opts.helloTimeoutMs ?? 10_000);
    ws.on("pong", () => (conn.alive = true));
    ws.on("message", (data, binary) => {
      conn.alive = true;
      if (binary) return this.error(conn, undefined, "bad_message", "binary messages aren't supported");
      this.handle(conn, data.toString());
    });
    ws.on("close", () => {
      this.conns.delete(conn);
      if (conn.helloTimer) clearTimeout(conn.helloTimer);
      if (conn.person && this.online.get(conn.person.id) === conn) {
        this.online.delete(conn.person.id);
        this.schedulePush();
      }
    });
    ws.on("error", (e) => this.log("warn", `connection error from ${remote}: ${e.message}`));
  }

  private beat(): void {
    for (const c of this.conns) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      c.ws.ping();
    }
  }

  private send(conn: Conn, m: WithoutId<HubMessage>): void {
    if (conn.ws.readyState === WebSocket.OPEN) conn.ws.send(JSON.stringify({ id: newId(), ...m }));
  }

  private error(conn: Conn, replyTo: string | undefined, code: Extract<HubMessage, { type: "error" }>["code"], message: string): void {
    this.send(conn, { type: "error", ...(replyTo ? { replyTo } : {}), code, message });
  }

  private refuse(
    conn: Conn,
    reason: Extract<HubMessage, { type: "refused" }>["reason"],
    message: string,
    replyTo?: string,
    update?: "client" | "host",
    elsewhere?: DeviceKind,
  ): void {
    this.send(conn, { type: "refused", ...(replyTo ? { replyTo } : {}), reason, message, hostVersion: PROTOCOL_VERSION, ...(update ? { update } : {}), ...(elsewhere ? { elsewhere } : {}) });
    if (conn.person && this.online.get(conn.person.id) === conn) this.online.delete(conn.person.id);
    conn.person = null;
    conn.ws.close(4000, reason);
  }

  private handle(conn: Conn, raw: string): void {
    const parsed = parseHubClientMessage(raw);
    if (!parsed.ok) {
      // A 0.3.x app's hello doesn't parse as 2.0 when it lacks fields; still tell it to update.
      const old = oldHello(raw);
      if (old && !conn.person) return this.versionCheck(conn, old) ? this.error(conn, old.id, "bad_message", parsed.error) : undefined;
      return this.error(conn, parsed.id, "bad_message", parsed.error);
    }
    const m = parsed.message;
    if (!conn.person) {
      if (m.type === "hello") return this.hello(conn, m);
      if (m.type === "join") return this.join(conn, m);
      if (m.type === "pair") return this.pair(conn, m);
      return this.error(conn, m.id, "not_allowed", "say hello first");
    }
    try {
      this.request(conn, conn.person, m);
    } catch (e) {
      if (e instanceof HubError) return this.error(conn, m.id, e.code, e.message);
      this.log("error", `hub error: ${(e as Error).stack ?? e}`);
      this.error(conn, m.id, "bad_message", "the hub couldn't do that");
    }
  }

  private versionCheck(conn: Conn, m: { id: string; version: string }): boolean {
    const v = checkVersion(m.version);
    conn.version = m.version;
    if (v.ok) return true;
    const message =
      v.update === "client"
        ? `this hub speaks protocol ${PROTOCOL_VERSION}; update the Huddle app`
        : `this app speaks protocol ${m.version}, newer than the hub's ${PROTOCOL_VERSION}; the hub needs updating`;
    this.refuse(conn, "version_mismatch", message, m.id, v.update);
    return false;
  }

  private hello(conn: Conn, m: Extract<HubClientMessage, { type: "hello" }>): void {
    if (!this.versionCheck(conn, m)) return;
    const found = this.store.personByToken(m.token);
    if (!found) return this.refuse(conn, "bad_token", "unknown token; join again with an invite code", m.id);
    if ("replaced" in found) return this.refuse(conn, "replaced", "you have joined from another device; this one is signed out", m.id);
    conn.device = found.device;
    this.signIn(conn, found.person, m.id);
  }

  /** A phone's first sign-in with the code from the person's PC app (hub 0002 decision 2). */
  private pair(conn: Conn, m: Extract<HubClientMessage, { type: "pair" }>): void {
    if (!this.versionCheck(conn, m)) return;
    const cutoff = Date.now() - 10 * 60_000;
    const recent = (this.failedJoins.get(conn.remote) ?? []).filter((t) => t > cutoff);
    this.failedJoins.set(conn.remote, recent);
    if (recent.length >= (this.opts.maxFailedJoins ?? 5)) return this.refuse(conn, "too_many_attempts", "too many wrong codes; wait a few minutes", m.id);
    const r = this.store.redeemPairing(m.code, m.client.name, this.now());
    if (!r.ok) {
      recent.push(Date.now());
      return this.refuse(conn, r.reason, r.message, m.id);
    }
    this.log("info", `${r.person.name} paired a phone`);
    this.store.log("device", `${r.person.name} paired a phone${r.replacedPhone ? " (replacing the old one)" : ""}`, { personId: r.person.id });
    const old = this.online.get(r.person.id);
    if (old && old.device?.kind === "phone") this.refuse(old, "replaced", "you paired another phone; this one is signed out");
    conn.device = this.store.device(r.person.id, "phone");
    this.signIn(conn, r.person, m.id, r.token);
  }

  private join(conn: Conn, m: Extract<HubClientMessage, { type: "join" }>): void {
    if (!this.versionCheck(conn, m)) return;
    const cutoff = Date.now() - 10 * 60_000;
    const recent = (this.failedJoins.get(conn.remote) ?? []).filter((t) => t > cutoff);
    this.failedJoins.set(conn.remote, recent);
    if (recent.length >= (this.opts.maxFailedJoins ?? 5)) return this.refuse(conn, "too_many_attempts", "too many wrong invite codes; wait a few minutes", m.id);
    const r = this.store.redeemInvite(m.code, m.client.name, this.now());
    if (!r.ok) {
      recent.push(Date.now());
      return this.refuse(conn, r.reason, r.message, m.id);
    }
    this.log("info", r.newDevice ? `${r.person.name} joined from a new device` : `${r.person.name} joined the hub`);
    this.store.log("join", r.newDevice ? `${r.person.name} joined from a new device` : `${r.person.name} joined`, { personId: r.person.id });
    if (r.newDevice) {
      const old = this.online.get(r.person.id);
      if (old) this.refuse(old, "replaced", "you joined from another device; this one is signed out");
      // Their old device's connections to projects end too (one device per person, decision 7).
      for (const p of this.processes.values()) p.disconnect(r.person.id, "replaced");
    }
    conn.device = this.store.device(r.person.id, "pc");
    this.signIn(conn, r.person, m.id, r.token);
  }

  private signIn(conn: Conn, person: Person, replyTo: string, token?: string): void {
    if (conn.helloTimer) clearTimeout(conn.helloTimer);
    conn.helloTimer = null;
    const previous = this.online.get(person.id);
    const kind = conn.device?.kind ?? "pc";
    if (previous && previous !== conn) {
      this.online.delete(person.id);
      if (previous.device?.kind !== kind) {
        // One connection at a time: the other device waits for "Use here" (hub 0002 decision 5).
        const where = kind === "phone" ? "your phone" : "your PC";
        this.refuse(previous, "duplicate", `in use on ${where}`, undefined, undefined, kind);
        for (const p of this.processes.values()) p.disconnect(person.id, `in use on ${where}`, kind);
      } else {
        this.refuse(previous, "duplicate", "you connected again from another window or computer with the same sign-in; this one is closed");
      }
    }
    if (conn.device) this.store.touchDevice(conn.device.id, this.now());
    queueMicrotask(() => this.devicesChanged(person.id));
    conn.person = person;
    this.online.set(person.id, conn);
    this.store.touch(person.id, this.now());
    this.log("info", `${person.name} signed in from ${conn.remote}`);
    if (!token) this.store.log("signin", `${person.name} signed in`, { personId: person.id });
    const cards = this.cards(person);
    conn.lastCards = JSON.stringify(cards);
    const local = kind === "pc" && this.isLocal(conn.remote, person) ? Object.fromEntries(this.store.projectsOf(person.id).map(({ project }) => [project.id, project.root])) : undefined;
    const latest = this.apps.latest();
    this.send(conn, {
      type: "hub.welcome",
      replyTo,
      person: { id: person.id, name: person.name, hubOwner: person.hubOwner },
      ...(token ? { token } : {}),
      projects: cards,
      ...(latest ? { app: { version: latest.version } } : {}),
      ...(local ? { local } : {}),
      device: kind,
      devices: this.devicesOf(person.id),
      ...(this.pushKey ? { push: { publicKey: this.pushKey } } : {}),
      phones: this.phones,
    });
    if (person.hubOwner) this.send(conn, { type: "hub.view", view: this.view() });
    this.schedulePush();
  }

  private cards(person: Person): ProjectCard[] {
    return this.store.projectsOf(person.id).map(({ project, role }) => {
      const p = this.processes.get(project.id);
      const pc = p?.pcWaiting.get(person.id) ?? 0;
      return { id: project.id, name: project.name, role, state: p?.state ?? "asleep", waiting: p?.waiting.get(person.id) ?? 0, ...(pc ? { waitingForPc: pc } : {}), ...(p?.state === "running" && p.activity ? { activity: p.activity } : {}), ...(project.setup !== "ready" ? { setup: project.setup } : {}) };
    });
  }

  view(): HubView {
    const names = new Map(this.store.people().map((p) => [p.id, p.name]));
    return {
      projects: this.store.projects().map((project) => {
        const p = this.processFor(project);
        const progress = this.starter.progress(project.id);
        return {
          id: project.id,
          name: project.name,
          root: project.root,
          state: p.state,
          idleMinutes: project.idleMinutes,
          alwaysOn: project.alwaysOn,
          settings: project.settings,
          startedAt: p.startedAt?.toISOString() ?? null,
          error: p.error,
          connected: p.connected.map((id) => names.get(id)).filter((n): n is string => !!n),
          waitingFor: p.waitingFor,
          ...(project.setup !== "ready" ? { setup: project.setup } : {}),
          ...(progress && (project.setup !== "ready" || project.localOnly) ? { progress } : {}),
          ...(this.stuck(project, p) ? { stuck: true } : {}),
          ...(project.localOnly ? { localOnly: true } : {}),
        };
      }),
      people: this.store.people().map((p) => ({
        id: p.id,
        name: p.name,
        hubOwner: p.hubOwner,
        device: p.device,
        lastSeen: p.lastSeen,
        online: this.online.has(p.id),
        devices: this.devicesOf(p.id),
      })),
      access: this.store.access(),
      usage: this.store.usage(30, this.now()),
      paused: this.paused,
      phones: this.phones,
    };
  }

  private devicesOf(personId: number): DeviceInfo[] {
    const on = this.online.get(personId)?.device?.kind;
    return this.store.devices(personId).map((d) => ({ kind: d.kind, name: d.name, lastSeen: d.lastSeen, online: on === d.kind }));
  }

  /** Tells the person's connected app that their devices changed. */
  private devicesChanged(personId: number): void {
    const c = this.online.get(personId);
    if (c) this.send(c, { type: "hub.devices", devices: this.devicesOf(personId) });
  }

  // ---- phone notifications (hub 0002 decision 7) -------------------------------

  private async pushTo(personId: number, payload: PushPayload): Promise<void> {
    const phone = this.store.device(personId, "phone");
    if (!phone?.push || !this.pushSender) return;
    const r = await this.pushSender(phone.push, payload).catch(() => "failed" as const);
    if (r === "gone") this.store.setPush(phone.id, null);
    if (r !== "sent") this.log("info", `push to ${personId}: ${r}`);
  }

  /** "New questions" when someone's waiting count grows while they're connected nowhere; at most one per gap. */
  private questionsPush(project: Project, proc: ProjectProcess): void {
    for (const [personId, n] of proc.waiting) {
      const key = `${project.id}:${personId}`;
      const before = this.lastWaiting.get(key) ?? 0;
      this.lastWaiting.set(key, n);
      if (n <= before || this.online.has(personId)) continue;
      const last = this.questionPushes.get(personId) ?? 0;
      if (Date.now() - last < (this.opts.questionsPushGapMs ?? 10 * 60_000)) continue;
      this.questionPushes.set(personId, Date.now());
      void this.pushTo(personId, { title: project.name, body: `${n} question${n === 1 ? "" : "s"} wait${n === 1 ? "s" : ""} for you`, kind: "questions", projectId: project.id });
    }
  }

  // ---- the phone app at /m/ (hub 0002 decision 6) -------------------------------

  private serveMobile(req: IncomingMessage, res: ServerResponse): boolean {
    const url = new URL(req.url ?? "/", "http://hub");
    if (url.pathname === "/m") {
      res.writeHead(301, { location: "/m/" }).end();
      return true;
    }
    if (!url.pathname.startsWith("/m/") || (req.method !== "GET" && req.method !== "HEAD")) return false;
    const root = join(this.opts.dataDir, "mobile");
    let rel = normalize(decodeURIComponent(url.pathname.slice(3)) || "index.html");
    if (rel.startsWith("..") || resolve(root, rel).indexOf(resolve(root)) !== 0) {
      res.writeHead(404).end();
      return true;
    }
    let file = join(root, rel);
    if (!existsSync(file) || !statSync(file).isFile()) {
      // An app route: the page handles it.
      if (extname(rel) && rel !== "index.html") {
        res.writeHead(404).end();
        return true;
      }
      rel = "index.html";
      file = join(root, rel);
      if (!existsSync(file)) {
        res.writeHead(503, { "content-type": "text/plain; charset=utf-8" }).end("The phone app isn't published on this hub yet (huddle-hub publish-app).");
        return true;
      }
    }
    const fresh = rel === "index.html" || rel === "sw.js" || rel === "manifest.webmanifest";
    res.writeHead(200, {
      "content-type": MIME[extname(rel).toLowerCase()] ?? "application/octet-stream",
      "cache-control": fresh ? "no-cache" : "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      ...(rel === "sw.js" ? { "service-worker-allowed": "/m/" } : {}),
    });
    res.end(req.method === "HEAD" ? undefined : readFileSync(file));
    return true;
  }

  /** Pushes changed cards to everyone and the view to hub owners, a moment after changes settle. */
  private schedulePush(): void {
    if (this.pushTimer || this.stopping) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      let view: HubView | null = null;
      for (const c of this.online.values()) {
        const cards = this.cards(c.person!);
        const text = JSON.stringify(cards);
        if (text !== c.lastCards) {
          c.lastCards = text;
          this.send(c, { type: "hub.projects", projects: cards });
        }
        if (c.person!.hubOwner) this.send(c, { type: "hub.view", view: (view ??= this.view()) });
      }
    }, this.opts.pushDelayMs ?? 200);
  }

  // ---- requests ---------------------------------------------------------------

  private request(conn: Conn, person: Person, m: HubClientMessage): void {
    if (m.type === "hello" || m.type === "join") return this.error(conn, m.id, "bad_message", "already signed in");
    if (m.type === "hub.open") {
      const project = this.store.project(m.projectId);
      if (!project || !this.store.roleOn(person.id, project.id)) throw new HubError("not_found", `no project ${m.projectId}`);
      if (project.setup !== "ready" && Number(conn.version.split(".")[1]) < 3) throw new HubError("not_allowed", `${project.name} is being set up: update the Huddle app to open it`);
      const proc = this.processFor(project);
      this.wake(proc).then(
        () =>
          this.send(conn, {
            type: "hub.ready",
            replyTo: m.id,
            projectId: project.id,
            path: `/p/${project.id}/ws`,
            git: `/p/${project.id}/git/root`,
            ticket: this.ticketFor(person, conn.device?.kind ?? "pc"),
          }),
        (e: Error) => this.error(conn, m.id, "unavailable", e.message.slice(0, 500)),
      );
      return;
    }
    // Phones: anyone, for their own devices (hub 0002).
    if (m.type === "hub.pair.create") {
      if (conn.device?.kind === "phone") throw new HubError("not_allowed", "add a phone from your PC app");
      const pairing = this.store.createPairing(person.id, this.now());
      const url = this.phones.url ? `${this.phones.url.replace(/\/$/, "")}/m/#pair=${encodeURIComponent(pairing.code)}` : null;
      return this.send(conn, { type: "hub.pair", replyTo: m.id, code: pairing.code, url, expiresAt: pairing.expiresAt });
    }
    if (m.type === "hub.push.subscribe") {
      if (conn.device?.kind !== "phone" || !conn.device) throw new HubError("not_allowed", "only a phone gets notifications");
      this.store.setPush(conn.device.id, m.subscription);
      conn.device = this.store.device(person.id, "phone");
      return this.send(conn, { type: "ok", replyTo: m.id });
    }
    if (m.type === "hub.device.revoke") {
      const targetId = m.personId ?? person.id;
      if (targetId !== person.id && !person.hubOwner) throw new HubError("not_allowed", "only the hub owner can sign out someone else's device");
      const target = this.store.person(targetId);
      if (!target) throw new HubError("not_found", `no person ${targetId}`);
      if (!this.store.revokeDevice(target.id, m.kind)) throw new HubError("not_found", `${target.name} has no ${m.kind === "phone" ? "phone" : "PC"} signed in`);
      this.store.log("device", `${target.name}'s ${m.kind === "phone" ? "phone" : "PC"} signed out by ${person.name}`, { personId: target.id });
      const c = this.online.get(target.id);
      if (c && c !== conn && c.device?.kind === m.kind) {
        this.refuse(c, "revoked", `this ${m.kind === "phone" ? "phone" : "PC"} was signed out`);
        for (const p of this.processes.values()) p.disconnect(target.id, "revoked");
      }
      this.send(conn, { type: "ok", replyTo: m.id });
      this.devicesChanged(target.id);
      return this.schedulePush();
    }
    // Everything else is the hub owner's (decision 11).
    if (!person.hubOwner) throw new HubError("not_allowed", "only the hub owner can do that");
    const ok = () => this.send(conn, { type: "ok", replyTo: m.id });
    const changed = () => this.schedulePush();
    switch (m.type) {
      case "hub.state":
        return this.send(conn, { type: "hub.view", replyTo: m.id, view: this.view() });
      case "hub.project.add": {
        const root = resolve(m.root);
        checkRoot(root);
        if (this.store.projects().some((p) => resolve(p.root).toLowerCase() === root.toLowerCase())) throw new HubError("conflict", "that folder is already a project");
        const project = this.store.addProject({ id: this.store.freeId(m.name), name: m.name, root, dataDir: dataDirFor(root) }, this.now());
        this.processFor(project);
        this.store.log("project", `project ${project.name} added (${root})`, { personId: person.id, projectId: project.id });
        const starter = existsSync(join(root, "huddle.json")) ? undefined : starterHuddleJson(root);
        this.send(conn, { type: "hub.project", replyTo: m.id, projectId: project.id, ...(starter ? { starter } : {}) });
        return changed();
      }
      case "hub.setup.check":
        return this.later(conn, m.id, this.starter.check(m.name, m.root).then((r) => ({ type: "hub.setup.checked", replyTo: m.id, ...r })));
      case "hub.github":
        return this.later(conn, m.id, this.starter.github().then((r) => ({ type: "hub.github", replyTo: m.id, ...r })));
      case "hub.setup.start":
        return this.later(conn, m.id, this.startProject(person, m.name, m.root, m.id));
      case "hub.setup.cancel": {
        const project = this.mustProject(m.projectId);
        if (project.setup !== "setting-up") throw new HubError("conflict", "only a setup that isn't confirmed yet can be cancelled");
        return this.later(conn, m.id, this.cancelSetup(person, project, m.id));
      }
      case "hub.setup.retry": {
        const project = this.mustProject(m.projectId);
        const s = this.store.setupOf(project.id);
        if (project.setup !== "failed" || !s?.card) throw new HubError("conflict", "there is nothing to try again");
        this.create(project.id, s.card, m.github === undefined ? s.github : m.github);
        return ok();
      }
      case "hub.setup.open": {
        const project = this.mustProject(m.projectId);
        if (project.setup !== "writing-docs") throw new HubError("conflict", "the project isn't waiting for its docs");
        this.setupDone(project.id, `${person.name} opened it before the docs were done`);
        return ok();
      }
      case "hub.project.publish": {
        const project = this.mustProject(m.projectId);
        if (project.setup !== "ready" || !project.localOnly) throw new HubError("conflict", `${project.name} isn't a local-only project`);
        return this.later(conn, m.id, this.publish(person, project, m.github, m.id));
      }
      case "hub.project.update": {
        const project = this.store.updateProject(m.projectId, {
          ...(m.idleMinutes !== undefined ? { idleMinutes: m.idleMinutes } : {}),
          ...(m.alwaysOn !== undefined ? { alwaysOn: m.alwaysOn } : {}),
          ...(m.settings ? { settings: m.settings } : {}),
        });
        const proc = this.processFor(project);
        // Settings reach the host at its next start; always on starts it now.
        if (project.alwaysOn) void this.wake(proc).catch(() => {});
        proc.lastActive = Date.now();
        this.store.log("project", `${project.name}'s settings changed`, { personId: person.id, projectId: project.id });
        ok();
        return changed();
      }
      case "hub.project.remove": {
        const project = this.mustProject(m.projectId);
        if (project.setup === "creating" || this.starter.isRunning(project.id)) throw new HubError("conflict", "it's being created: wait until that's done");
        const proc = this.processes.get(project.id);
        this.store.removeProject(project.id);
        this.processes.delete(project.id);
        void proc?.stop();
        this.store.log("project", `project ${project.name} removed (its data stays on disk)`, { personId: person.id, projectId: project.id });
        ok();
        return changed();
      }
      case "hub.project.start": {
        const proc = this.processFor(this.mustProject(m.projectId));
        void this.wake(proc, true).catch(() => {});
        ok();
        return changed();
      }
      case "hub.project.stop": {
        const proc = this.processFor(this.mustProject(m.projectId));
        void proc.stop();
        this.store.log("stop", `${proc.project.name} stopped by ${person.name}`, { personId: person.id, projectId: proc.project.id });
        ok();
        return changed();
      }
      case "hub.project.huddleJson": {
        const project = this.mustProject(m.projectId);
        let json: unknown;
        try {
          json = JSON.parse(m.text);
        } catch {
          throw new HubError("bad_message", "huddle.json isn't valid JSON");
        }
        // The host reads it leniently (host 0004 decision 8); here only its shape is checked.
        const o = json as Record<string, unknown> | null;
        if (!o || typeof o !== "object" || Array.isArray(o)) throw new HubError("bad_message", "huddle.json must be a JSON object");
        if (o.commands !== undefined && (typeof o.commands !== "object" || o.commands === null || Array.isArray(o.commands)))
          throw new HubError("bad_message", "huddle.json: commands must be an object of named commands");
        writeFileSync(join(project.root, "huddle.json"), m.text.endsWith("\n") ? m.text : m.text + "\n");
        this.processFor(project).event(
          `The hub owner (${person.name}) saved huddle.json at the codebase root from the hub. Review it, commit it and push it, then tell the owner what it sets up.`,
        );
        this.store.log("project", `${person.name} saved ${project.name}'s huddle.json`, { personId: person.id, projectId: project.id });
        return ok();
      }
      case "hub.invite.create": {
        const inv = this.store.createInvite({ name: m.name, grants: m.grants }, this.now());
        this.store.log("invite", `invite made for ${m.name}${m.grants.length ? ` (${m.grants.map((g) => `${g.projectId}: ${g.role}`).join(", ")})` : ""}`, { personId: person.id });
        return this.send(conn, { type: "hub.invite", replyTo: m.id, code: inv.code, name: m.name, expiresAt: inv.expiresAt });
      }
      case "hub.person.remove":
      case "hub.person.revoke": {
        const target = this.store.person(m.personId);
        if (!target) throw new HubError("not_found", `no person ${m.personId}`);
        if (m.type === "hub.person.remove") this.store.remove(target.id);
        else this.store.revoke(target.id);
        const verb = m.type === "hub.person.remove" ? "removed" : "signed out";
        this.store.log("person", `${target.name} ${verb}`, { personId: target.id });
        const c = this.online.get(target.id);
        if (c && c !== conn) this.refuse(c, "revoked", `the hub owner ${verb} you`);
        for (const p of this.processes.values()) p.disconnect(target.id, "revoked");
        ok();
        return changed();
      }
      case "hub.access.set": {
        const target = this.store.person(m.personId);
        if (!target) throw new HubError("not_found", `no person ${m.personId}`);
        const project = this.mustProject(m.projectId);
        const before = this.store.roleOn(target.id, project.id);
        this.store.setAccess(target.id, project.id, m.role);
        const after = this.store.roleOn(target.id, project.id);
        this.store.log("access", `${target.name} on ${project.name}: ${after ?? "no access"}`, { personId: target.id, projectId: project.id });
        // A changed role means a new pass: they reconnect (or lose the project) at once (product 0004 decision 11).
        if (before !== after) this.processes.get(project.id)?.disconnect(target.id, after ? "role changed" : "access removed");
        ok();
        return changed();
      }
      case "hub.activity":
        return this.send(conn, { type: "hub.activity", replyTo: m.id, entries: this.store.activity(m.limit ?? 100) });
    }
  }

  /** Starts the publishing and answers; the steps then show on the project's card. */
  private async publish(person: Person, project: Project, github: GithubChoice, replyTo: string): Promise<WithoutId<HubMessage>> {
    const proc = this.processFor(project);
    // The agents finish what they're doing first; nobody opens it meanwhile (hub 0004 "Publish").
    const { work } = await this.starter.publish(project.id, github, () => proc.stop());
    this.store.log("project", `publishing ${project.name} to GitHub (${github.account}, ${github.visibility})`, { personId: person.id, projectId: project.id });
    this.schedulePush();
    void work.then((ok) => {
      if (ok) {
        proc.project = this.store.setSetup(project.id, "ready", false);
        const names = [github.root, ...Object.values(github.repos)].map((r) => `https://github.com/${github.account}/${r}`).join(", ");
        proc.event(`The hub owner published this project to GitHub: ${names}. It had no remote until now. Put the addresses in the docs (the root CLAUDE.md, and where commits are linked), and commit. Pushing needs approval as usual.`);
      }
      this.store.log("project", ok ? `${project.name} is on GitHub` : `publishing ${project.name} stopped at a step that failed`, { projectId: project.id });
      this.schedulePush();
    });
    return { type: "ok", replyTo };
  }

  private mustProject(id: string): Project {
    const p = this.store.project(id);
    if (!p) throw new HubError("not_found", `no project ${id}`);
    return p;
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json",
};

/** A project's root: an existing folder, a git repository, with a remote the lead can push to (decision 19). */
function realPath(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return resolve(p);
  }
}

function checkRoot(root: string): void {
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new HubError("not_found", `no folder ${root}`);
  const git = (...args: string[]) => {
    try {
      return execFileSync("git", ["-C", root, ...args], { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null;
    }
  };
  const top = git("rev-parse", "--show-toplevel");
  if (top === null) throw new HubError("bad_message", `${root} isn't a git repository`);
  // Both through realpath: a short (8.3) Windows name or a link must still match git's long path.
  if (realPath(top).toLowerCase() !== realPath(root).toLowerCase()) throw new HubError("bad_message", `${root} is inside the repository ${top}; add its root instead`);
  if (!git("remote")) throw new HubError("bad_message", `${root} has no git remote for the lead to push to`);
}

/** The id and version of something that looks like a hello or join, even an old one. */
function oldHello(raw: string): { id: string; version: string } | null {
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    if ((o.type === "hello" || o.type === "join") && typeof o.id === "string" && typeof o.version === "string") return { id: o.id, version: o.version };
  } catch {
    // not JSON
  }
  return null;
}
