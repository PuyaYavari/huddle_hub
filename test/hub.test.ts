// The hub with real host processes (no Claude lead): sign-in and join, project cards, waking a
// host and forwarding WebSocket and git with the pass, access changes, careful and idle stops,
// crash restarts and failure, the shared usage pause, the owner's requests, adopting a host, app
// updates for old apps (hub 0001, host 0007, product 0004).
import { PROTOCOL_VERSION } from "@huddle/protocol";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Store as HostStore } from "@huddle/host/dist/store.js";
import { adopt } from "../src/adopt.js";
import { Hub } from "../src/hub.js";
import { HubStore } from "../src/store.js";
import { WsClient } from "./wsclient.js";

const hostCli = join(fileURLToPath(new URL(".", import.meta.url)), "..", "node_modules", "@huddle", "host", "dist", "cli.js");
const tmp = (p: string) => mkdtempSync(join(tmpdir(), `huddle-hub-${p}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "ignore" });

function repo(withRemote = true): string {
  const dir = tmp("repo");
  git(dir, "init", "-q", "-b", "master");
  writeFileSync(join(dir, "README.md"), "hi\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "one");
  if (withRemote) git(dir, "remote", "add", "origin", "https://example.invalid/x.git");
  return dir;
}

async function until(cond: () => boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 50));
  }
}

interface Setup {
  hub: Hub;
  store: HubStore;
  base: string;
  ws: string;
  owner: { token: string; c: WsClient };
  dev: { token: string; id: number };
}

async function setup(extra: Partial<ConstructorParameters<typeof Hub>[0]> = {}): Promise<Setup> {
  const dataDir = tmp("data");
  const store = new HubStore(join(dataDir, "hub.db"));
  const now = new Date();
  store.addProject({ id: "alpha", name: "Alpha", root: repo(), dataDir: tmp("alpha") }, now);
  store.addProject({ id: "beta", name: "Beta", root: repo(), dataDir: tmp("beta") }, now);
  const hub = new Hub({ store, dataDir, listen: [{ host: "127.0.0.1", port: 0 }], hostCli, lead: false, pushDelayMs: 20, phones: { url: null, ready: false, hint: null }, ...extra });
  const [bound] = await hub.start();
  const base = `http://127.0.0.1:${bound!.port}`;
  const ws = `ws://127.0.0.1:${bound!.port}`;
  const ownerInv = store.createInvite({ name: "Puya", hubOwner: true }, now);
  const c = await WsClient.connect(`${ws}/ws`);
  const welcome = await c.join(ownerInv.code);
  expect(welcome.type).toBe("hub.welcome");
  const devInv = store.createInvite({ name: "Adrian", grants: [{ projectId: "alpha", role: "developer" }] }, now);
  const r = store.redeemInvite(devInv.code, "laptop", now);
  if (!r.ok) throw new Error(r.message);
  return { hub, store, base, ws, owner: { token: welcome.token as string, c }, dev: { token: r.token, id: r.person.id } };
}

describe("the hub with real hosts", () => {
  let s: Setup;
  beforeAll(async () => {
    s = await setup();
  }, 30_000);
  afterAll(async () => {
    await s.hub.stop();
  }, 30_000);

  it("welcomes the hub owner with every project, local roots and the view", async () => {
    const c = await WsClient.connect(`${s.ws}/ws`);
    const w = await c.hello(s.owner.token);
    expect(w).toMatchObject({ type: "hub.welcome", person: { name: "Puya", hubOwner: true } });
    expect((w.projects as { id: string; role: string; state: string }[]).map((p) => [p.id, p.role, p.state])).toEqual([
      ["alpha", "owner", "asleep"],
      ["beta", "owner", "asleep"],
    ]);
    expect(Object.keys(w.local as object)).toEqual(["alpha", "beta"]);
    const v = await c.next("hub.view");
    expect((v.view as { people: { name: string; online: boolean }[] }).people.map((p) => p.name)).toEqual(["Puya", "Adrian"]);
    // The same sign-in again closes the earlier connection (one at a time); later tests use this one.
    expect(await s.owner.c.next("refused")).toMatchObject({ reason: "duplicate" });
    s.owner.c = c;
  });

  it("refuses bad tokens and old apps (with the update hint)", async () => {
    const a = await WsClient.connect(`${s.ws}/ws`);
    expect(await a.hello("nope")).toMatchObject({ type: "refused", reason: "bad_token" });
    const b = await WsClient.connect(`${s.ws}/ws`);
    expect(await b.hello(s.dev.token, "1.8")).toMatchObject({ type: "refused", reason: "version_mismatch", update: "client", hostVersion: PROTOCOL_VERSION });
  });

  it("shows a developer only their projects and keeps owner requests from them", async () => {
    const c = await WsClient.connect(`${s.ws}/ws`);
    const w = await c.hello(s.dev.token);
    expect(w.projects).toEqual([{ id: "alpha", name: "Alpha", role: "developer", state: "asleep", waiting: 0 }]);
    expect(await c.request({ type: "hub.open", projectId: "beta" })).toMatchObject({ type: "error", code: "not_found" });
    expect(await c.request({ type: "hub.state" })).toMatchObject({ type: "error", code: "not_allowed" });
    c.close();
  });

  it("wakes a project on open and forwards its WebSocket with the pass", async () => {
    const c = await WsClient.connect(`${s.ws}/ws`);
    await c.hello(s.dev.token);
    const ready = await c.request({ type: "hub.open", projectId: "alpha" }, 30_000);
    expect(ready).toMatchObject({ type: "hub.ready", projectId: "alpha", path: "/p/alpha/ws", git: "/p/alpha/git/root" });
    const cards = await c.next("hub.projects", (m) => (m.projects as { state: string }[])[0]?.state === "running");
    expect(cards).toBeTruthy();
    const p = await WsClient.connect(`${s.ws}/p/alpha/ws`, { Authorization: `Bearer ${s.dev.token}` });
    const hw = await p.hello("ignored-behind-the-hub");
    expect(hw).toMatchObject({ type: "welcome", developer: { name: "Adrian", role: "developer" } });
    // On the hub's own computer (loopback here) the host offers its codebase folder.
    expect(hw.local).toBeTruthy();
    await until(() => s.hub.process("alpha")!.connected.includes(s.dev.id));
    p.close();
    c.close();
  }, 40_000);

  it("turns away project connections without a token or access", async () => {
    await expect(WsClient.connect(`${s.ws}/p/alpha/ws`)).rejects.toThrow(/401/);
    const devOnBeta = WsClient.connect(`${s.ws}/p/beta/ws`, { Authorization: `Bearer ${s.dev.token}` });
    await expect(devOnBeta).rejects.toThrow(/403/);
    await expect(WsClient.connect(`${s.ws}/p/nope/ws`, { Authorization: `Bearer ${s.dev.token}` })).rejects.toThrow(/404/);
  });

  it("forwards git to the project's clone with the pass", async () => {
    const url = `${s.base}/p/alpha/git/root/info/refs?service=git-upload-pack`;
    expect((await fetch(url)).status).toBe(401);
    const auth = `Basic ${Buffer.from(`x:${s.dev.token}`).toString("base64")}`;
    const r = await fetch(url, { headers: { Authorization: auth } });
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("refs/heads/master");
    const beta = await fetch(`${s.base}/p/beta/git/root/info/refs?service=git-upload-pack`, { headers: { Authorization: auth } });
    expect(beta.status).toBe(403);
  }, 30_000);

  it("disconnects someone whose access is removed, and updates their cards", async () => {
    const c = await WsClient.connect(`${s.ws}/ws`);
    await c.hello(s.dev.token);
    await c.request({ type: "hub.open", projectId: "alpha" }, 30_000);
    const p = await WsClient.connect(`${s.ws}/p/alpha/ws`, { Authorization: `Bearer ${s.dev.token}` });
    await p.hello("x");
    await until(() => s.hub.process("alpha")!.connected.includes(s.dev.id));
    const o = s.owner.c;
    expect(await o.request({ type: "hub.access.set", personId: s.dev.id, projectId: "alpha", role: null })).toMatchObject({ type: "ok" });
    const closed = await p.closed;
    expect(closed.code).toBe(4000);
    expect((await c.next("hub.projects")).projects).toEqual([]);
    expect(await o.request({ type: "hub.access.set", personId: s.dev.id, projectId: "alpha", role: "developer" })).toMatchObject({ type: "ok" });
    expect(((await c.next("hub.projects")).projects as unknown[]).length).toBe(1);
    c.close();
  }, 40_000);

  it("pauses every running lead when one hits the usage limit, and resumes them", async () => {
    await s.hub.process("alpha")!.ensureRunning();
    await s.hub.process("beta")!.ensureRunning();
    const beta = s.hub.process("beta")!;
    const calls: string[] = [];
    const origPause = beta.pause.bind(beta);
    const origResume = beta.resume.bind(beta);
    beta.pause = (r, u) => (calls.push("pause"), origPause(r, u));
    beta.resume = () => (calls.push("resume"), origResume());
    s.hub.process("alpha")!.emit("limit", "usage limit", Date.now() + 300);
    expect(calls).toEqual(["pause"]);
    expect(s.hub.view().paused).toMatchObject({ reason: "usage limit" });
    await until(() => calls.includes("resume"), 3000);
    expect(s.hub.view().paused).toBeNull();
  }, 40_000);

  it("stops a project carefully on the owner's request", async () => {
    await s.hub.process("beta")!.ensureRunning();
    expect(await s.owner.c.request({ type: "hub.project.stop", projectId: "beta" })).toMatchObject({ type: "ok" });
    await until(() => s.hub.process("beta")!.state === "asleep");
    expect(s.store.activity(20).some((a) => a.kind === "stop" && a.projectId === "beta")).toBe(true);
  }, 40_000);

  it("restarts a crashed host", async () => {
    const alpha = s.hub.process("alpha")!;
    await alpha.ensureRunning();
    const before = alpha.startedAt;
    const port = alpha.port;
    alpha.kill();
    await until(() => alpha.state === "running" && alpha.startedAt !== before);
    expect(alpha.port).not.toBe(port);
    expect(alpha.error).toBeNull();
  }, 40_000);

  it("gives the owner invites that grant projects", async () => {
    const inv = await s.owner.c.request({ type: "hub.invite.create", name: "Sam", grants: [{ projectId: "beta", role: "owner" }] });
    expect(inv).toMatchObject({ type: "hub.invite", name: "Sam" });
    const c = await WsClient.connect(`${s.ws}/ws`);
    const w = await c.join(inv.code as string);
    expect(w).toMatchObject({ type: "hub.welcome", person: { name: "Sam", hubOwner: false } });
    expect((w.projects as { id: string; role: string }[]).map((p) => [p.id, p.role])).toEqual([["beta", "owner"]]);
    // Signing Sam out ends their hub connection.
    const sam = s.store.people().find((p) => p.name === "Sam")!;
    expect(await s.owner.c.request({ type: "hub.person.revoke", personId: sam.id })).toMatchObject({ type: "ok" });
    expect(await c.next("refused")).toMatchObject({ reason: "revoked" });
  });

  it("adds a project from a git folder with a remote, offering a starter huddle.json", async () => {
    const dir = repo();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "vitest", build: "tsc" } }));
    const r = await s.owner.c.request({ type: "hub.project.add", name: "Gamma", root: dir });
    expect(r).toMatchObject({ type: "hub.project", projectId: "gamma" });
    expect(JSON.parse(r.starter as string).commands).toBeTruthy();
    expect(await s.owner.c.request({ type: "hub.project.add", name: "Again", root: dir })).toMatchObject({ type: "error", code: "conflict" });
    expect(await s.owner.c.request({ type: "hub.project.add", name: "NoRemote", root: repo(false) })).toMatchObject({ type: "error", message: expect.stringMatching(/no git remote/) });
    expect(await s.owner.c.request({ type: "hub.project.add", name: "NoGit", root: tmp("plain") })).toMatchObject({ type: "error", message: expect.stringMatching(/isn't a git repository/) });
    // Saving huddle.json writes it and leaves the lead a note to commit it (kept while asleep).
    expect(await s.owner.c.request({ type: "hub.project.huddleJson", projectId: "gamma", text: "[1]" })).toMatchObject({ type: "error", code: "bad_message" });
    expect(await s.owner.c.request({ type: "hub.project.huddleJson", projectId: "gamma", text: r.starter })).toMatchObject({ type: "ok" });
    expect(existsSync(join(dir, "huddle.json"))).toBe(true);
    const gamma = s.store.project("gamma")!;
    expect(readFileSync(join(gamma.dataDir, "pending-events.json"), "utf8")).toMatch(/commit it/);
    expect(await s.owner.c.request({ type: "hub.project.remove", projectId: "gamma" })).toMatchObject({ type: "ok" });
  });

  it("serves app updates only with a token", async () => {
    const from = tmp("release");
    writeFileSync(join(from, "Huddle-Setup-9.9.9.exe"), "exe");
    writeFileSync(join(from, "latest.yml"), "version: 9.9.9\npath: Huddle-Setup-9.9.9.exe\nsha512: x\n");
    s.hub.apps.publish(from);
    expect((await fetch(`${s.base}/app/latest.yml`)).status).toBe(401);
    const r = await fetch(`${s.base}/app/latest.yml`, { headers: { Authorization: `Bearer ${s.dev.token}` } });
    expect(r.status).toBe(200);
    expect(await r.text()).toContain("9.9.9");
    expect((await fetch(`${s.base}/download`)).status).toBe(200);
  });
});

describe("idle stops and failures", () => {
  let s: Setup | null = null;
  afterEach(async () => {
    await s?.hub.stop();
    s = null;
  }, 30_000);

  it("stops a host nobody uses after its idle time", async () => {
    s = await setup({ idleCheckMs: 50 });
    const alpha = s.hub.process("alpha")!;
    await alpha.ensureRunning();
    s.store.updateProject("alpha", { idleMinutes: 5 });
    alpha.project = s.store.project("alpha")!;
    alpha.lastActive = Date.now() - 6 * 60_000;
    await until(() => alpha.state === "asleep");
  }, 40_000);

  it("marks a project failed after three restarts, with the log", async () => {
    const bad = join(tmp("badcli"), "bad.mjs");
    writeFileSync(bad, "console.error('boom'); process.exit(3);\n");
    s = await setup({ hostCli: bad });
    const c = await WsClient.connect(`${s.ws}/ws`);
    await c.hello(s.dev.token);
    const r = await c.request({ type: "hub.open", projectId: "alpha" }, 30_000);
    expect(r).toMatchObject({ type: "error", code: "unavailable" });
    const alpha = s.hub.process("alpha")!;
    expect(alpha.state).toBe("failed");
    expect(alpha.error).toMatch(/code 3[\s\S]*boom/);
    expect(await c.request({ type: "hub.open", projectId: "alpha" })).toMatchObject({ type: "error", code: "unavailable" });
    c.close();
  }, 40_000);
});

describe("adopting a host that ran on its own", () => {
  it("keeps its data and gives its people hub accounts with the same tokens", async () => {
    const root = repo();
    const data = tmp("hostdata");
    mkdirSync(data, { recursive: true });
    const host = new HostStore(join(data, "huddle.db"));
    const now = new Date();
    const redeem = (spec: Parameters<HostStore["createInvite"]>[0]) => {
      const r = host.redeemInvite(host.createInvite(spec, now).code, now);
      if (!r.ok) throw new Error(r.message);
      return r;
    };
    const owner = redeem({ name: "Puya", role: "owner" });
    const dev = redeem({ name: "Adrian", role: "developer" });
    const gone = redeem({ name: "Gone", role: "developer" });
    host.revoke(gone.developer.name, now);
    host.close();

    const store = new HubStore(":memory:");
    const r = adopt(store, { codebase: root, hostCli, dataDir: data, name: "PuyaCraft" });
    expect(r.project).toMatchObject({ id: "puyacraft", dataDir: data });
    expect(r.people).toEqual([
      { name: "Puya", role: "owner", hubOwner: true },
      { name: "Adrian", role: "developer", hubOwner: false },
    ]);
    expect(r.skipped).toEqual(["Gone"]);
    const p = store.personByToken(owner.token);
    expect(p && "person" in p && p.person.hubOwner).toBe(true);
    const a = store.personByToken(dev.token);
    expect(a && "person" in a && store.roleOn(a.person.id, "puyacraft")).toBe("developer");
    expect(() => adopt(store, { codebase: root, hostCli, dataDir: data })).toThrow(/already a project/);
  }, 20_000);
});
