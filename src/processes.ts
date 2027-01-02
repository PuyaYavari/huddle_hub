// One host process per project (product 0004 decisions 2, 5, 18; hub 0001 decision 1): started
// with `fork`, so the hub and the host talk over the IPC channel; asleep → starting → running →
// stopping → asleep; a crash restarts it up to 3 times in 10 minutes, then it's failed until the
// owner starts it again.
import { fork, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HostToHub, type HostSetup, type HubToHost, type ProjectState } from "@huddle/protocol";
import type { Project } from "./store.js";

export const RESTARTS = 3;
export const RESTART_WINDOW_MS = 10 * 60_000;

export interface ProcessEvents {
  /** Anything people or the owner see changed (state, who is connected, badges). */
  changed: [];
  usage: [u: { tokensIn: number; tokensOut: number; cost: number }];
  limit: [reason: string, until: number];
  /** Something for people's phones (hub 0002 decision 7). */
  notify: [m: Extract<HostToHub, { type: "notify" }>];
  /** A project being set up: the card was confirmed, or its docs are written (hub 0004). */
  setup: [m: Extract<HostToHub, { type: "setup.confirmed" | "setup.done" }>];
  log: [level: "info" | "warn" | "error", text: string];
}

export interface ProcessOptions {
  /** huddle-host's cli.js, from the same build (hub 0001: versions always match). */
  hostCli: string;
  /** The key of the passes (made at each hub start, kept in memory). */
  key: Buffer;
  /** Run the Claude lead and builder (off in tests). */
  lead: boolean;
  readyTimeoutMs?: number;
  /** Extra node arguments or environment for tests. */
  env?: NodeJS.ProcessEnv;
  /** What to tell a host whose project is being set up (host 0010). */
  setupFor?: (project: Project) => HostSetup | undefined;
}

export class ProjectProcess extends EventEmitter<ProcessEvents> {
  state: ProjectState = "asleep";
  port: number | null = null;
  startedAt: Date | null = null;
  error: string | null = null;
  connected: number[] = [];
  waiting = new Map<number, number>();
  /** Per person: things that wait for their PC (client 0007 decision 8). */
  pcWaiting = new Map<number, number>();
  /** 2.2: the agents at work, for the cards (hub 0003 decision 1). */
  activity: "building" | "lead" | undefined = undefined;
  busy = false;
  waitingFor: ("lead" | "builder")[] = [];
  /** When someone was last connected or the lead last worked (for idle stops, decision 5). */
  lastActive = Date.now();
  private child: ChildProcess | null = null;
  private crashes: number[] = [];
  private readyWaiters: { resolve: () => void; reject: (e: Error) => void }[] = [];
  private stopWaiters: (() => void)[] = [];
  private paused: { reason: string; until: number } | null = null;

  constructor(
    public project: Project,
    protected readonly opts: ProcessOptions,
  ) {
    super();
  }

  /** Resolves once the host is running; starts it if it's asleep. A failed project needs the owner's start (decision 18). */
  ensureRunning(byOwner = false): Promise<void> {
    if (this.state === "running") return Promise.resolve();
    if (this.state === "failed" && !byOwner) return Promise.reject(new Error(`${this.project.name} failed to start; the hub owner can start it again`));
    if (this.state === "stopping") {
      // Let the stop finish, then start again.
      return new Promise<void>((resolve) => this.stopWaiters.push(resolve)).then(() => this.ensureRunning(byOwner));
    }
    const p = new Promise<void>((resolve, reject) => this.readyWaiters.push({ resolve, reject }));
    if (this.state === "asleep" || this.state === "failed") {
      if (byOwner) this.crashes = [];
      this.launch();
    }
    return p;
  }

  /** Starts the host; the e2e tests put an in-process host here instead of a process. */
  protected launch(): void {
    const { project } = this;
    mkdirSync(project.dataDir, { recursive: true });
    this.state = "starting";
    this.error = null;
    this.emit("changed");
    this.emit("log", "info", `starting ${project.name}`);
    const args = ["start", "--hub", "--codebase", project.root, "--data", project.dataDir, "--port", "0", ...(this.opts.lead ? ["--lead"] : [])];
    const child = fork(this.opts.hostCli, args, { stdio: ["ignore", "ignore", "pipe", "ipc"], env: { ...process.env, ...this.opts.env }, windowsHide: true });
    this.child = child;
    let stderr = "";
    child.stderr?.on("data", (d: Buffer) => (stderr = (stderr + d.toString()).slice(-4000)));
    const timer = setTimeout(() => {
      if (this.state === "starting" && this.child === child) {
        this.emit("log", "warn", `${project.name} didn't get ready in time`);
        child.kill();
      }
    }, this.opts.readyTimeoutMs ?? 60_000);
    child.on("message", (raw) => {
      const m = HostToHub.safeParse(raw);
      if (!m.success) return this.emit("log", "warn", `bad message from ${project.name}'s host`);
      this.handle(m.data);
      if (m.data.type === "ready") clearTimeout(timer);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (this.child !== child) return;
      this.child = null;
      this.exited(code, stderr);
    });
    child.on("error", (e) => this.emit("log", "error", `${project.name}: ${e.message}`));
    const setup = this.opts.setupFor?.(project);
    this.send({ type: "init", key: this.opts.key.toString("base64"), projectId: project.id, settings: project.settings, ...(setup ? { setup } : {}) });
  }

  protected handle(m: HostToHub): void {
    switch (m.type) {
      case "ready":
        this.state = "running";
        this.port = m.port;
        this.startedAt = new Date();
        this.lastActive = Date.now();
        this.emit("log", "info", `${this.project.name} is running`);
        for (const w of this.readyWaiters.splice(0)) w.resolve();
        if (this.paused && this.paused.until > Date.now()) this.send({ type: "pause", ...this.paused });
        break;
      case "state":
        this.connected = m.connected;
        this.waiting = new Map(m.waiting.map((w) => [w.hubId, w.questions]));
        this.pcWaiting = new Map(m.waiting.filter((w) => w.pc).map((w) => [w.hubId, w.pc!]));
        this.busy = m.busy;
        this.activity = m.activity;
        if (m.connected.length || m.busy) this.lastActive = Date.now();
        break;
      case "usage":
        this.emit("usage", m);
        return;
      case "limit":
        this.emit("limit", m.reason, m.until);
        return;
      case "notify":
        this.emit("notify", m);
        return;
      case "setup.confirmed":
      case "setup.done":
        this.emit("setup", m);
        return;
      case "stopping":
        this.waitingFor = m.waitingFor;
        break;
    }
    this.emit("changed");
  }

  protected exited(code: number | null, stderr: string): void {
    const wasStopping = this.state === "stopping";
    this.port = null;
    this.startedAt = null;
    this.connected = [];
    this.busy = false;
    this.activity = undefined;
    this.waitingFor = [];
    if (wasStopping && code === 0) {
      this.state = "asleep";
      this.emit("log", "info", `${this.project.name} stopped`);
      this.emit("changed");
      for (const w of this.stopWaiters.splice(0)) w();
      return;
    }
    // A crash (or a start that never got ready): restart a few times, then give up (decision 18).
    const now = Date.now();
    this.crashes = [...this.crashes.filter((t) => now - t < RESTART_WINDOW_MS), now];
    const why = `exited with code ${code}`;
    this.emit("log", "warn", `${this.project.name} ${why}`);
    if (this.crashes.length <= RESTARTS && !wasStopping) {
      this.state = "asleep";
      this.launch();
      return;
    }
    this.state = wasStopping ? "asleep" : "failed";
    this.error = wasStopping ? null : `${why}\n${this.lastLog(stderr)}`.slice(0, 4000);
    const err = new Error(`${this.project.name} failed to start`);
    for (const w of this.readyWaiters.splice(0)) w.reject(err);
    for (const w of this.stopWaiters.splice(0)) w();
    this.emit("changed");
  }

  /** The host's last log lines, for the owner (decision 18). */
  private lastLog(stderr: string): string {
    const file = join(this.project.dataDir, "huddle.log");
    const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).slice(-15) : [];
    return [...lines, ...(stderr.trim() ? ["stderr:", ...stderr.trim().split(/\r?\n/).slice(-10)] : [])].join("\n");
  }

  /** Asks the host to finish its work and exit (host 0007 decision 1); resolves when it has. */
  stop(): Promise<void> {
    if (this.state === "asleep" || this.state === "failed") {
      this.state = this.state === "failed" ? "asleep" : this.state;
      this.emit("changed");
      return Promise.resolve();
    }
    const done = new Promise<void>((resolve) => this.stopWaiters.push(resolve));
    if (this.state !== "stopping") {
      this.state = "stopping";
      this.emit("changed");
      this.send({ type: "stop" });
    }
    return done;
  }

  /** Ends a host that is stopping but takes too long (a cancelled setup): no restart follows. */
  cutShort(): void {
    if (this.state === "stopping") this.kill();
  }

  /** Force-ends the process (hub shutdown after the careful stop timed out). */
  kill(): void {
    this.child?.kill();
  }

  disconnect(hubId: number, reason: string, elsewhere?: "pc" | "phone"): void {
    this.send({ type: "disconnect", hubId, reason, ...(elsewhere ? { elsewhere } : {}) });
  }

  pause(reason: string, until: number): void {
    this.paused = { reason, until };
    this.send({ type: "pause", reason, until });
  }

  resume(): void {
    this.paused = null;
    this.send({ type: "resume" });
  }

  /** A note for the lead; kept for its next start when the host is asleep (host 0007 decision 1). */
  event(text: string): void {
    if (this.state === "running" || this.state === "starting") return this.send({ type: "event", text });
    const file = join(this.project.dataDir, "pending-events.json");
    let saved: { events?: string[]; low?: string[] } = {};
    try {
      if (existsSync(file)) saved = JSON.parse(readFileSync(file, "utf8")) as typeof saved;
    } catch {
      saved = {};
    }
    mkdirSync(this.project.dataDir, { recursive: true });
    writeFileSync(file, JSON.stringify({ events: [...(saved.events ?? []), text], low: saved.low ?? [] }));
  }

  protected send(m: HubToHost): void {
    if (this.child?.connected) this.child.send(m);
  }
}
