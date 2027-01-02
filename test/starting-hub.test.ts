// Hub 0004 tests through the hub's own connection: from the form to a ready project, only the hub
// owner seeing it until then, old apps, retry, "open anyway", cancelling, publishing.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HubToHost } from "@huddle/protocol";
import { Hub } from "../src/hub.js";
import { ProjectProcess, type ProcessOptions } from "../src/processes.js";
import type { Project } from "../src/store.js";
import { CARD, choice, starter, tmp } from "./starting-rig.js";
import { WsClient } from "./wsclient.js";

/** A project's host that the test plays: it records what the hub sends and says what the test says. */
class FakeHost extends ProjectProcess {
  sent: HubToHost[] = [];
  starts = 0;
  protected override launch(): void {
    this.starts++;
    mkdirSync(this.project.dataDir, { recursive: true });
    const setup = this.opts.setupFor?.(this.project);
    this.sent.push({ type: "init", key: "k".repeat(16), projectId: this.project.id, settings: this.project.settings, ...(setup ? { setup } : {}) });
    this.handle({ type: "ready", port: 1 });
  }
  protected override send(m: HubToHost): void {
    this.sent.push(m);
    if (m.type === "stop") setImmediate(() => this.exited(0, ""));
  }
  say(m: Parameters<ProjectProcess["handle"]>[0]): void {
    this.handle(m);
  }
}

describe("through the hub", () => {
  let stop: (() => Promise<void>) | null = null;
  afterEach(async () => {
    await stop?.();
    stop = null;
  });

  async function setup() {
    const r = starter();
    const hosts = new Map<string, FakeHost>();
    const factory = (p: Project, o: ProcessOptions) => {
      const h = new FakeHost(p, o);
      hosts.set(p.id, h);
      return h;
    };
    const now = new Date();
    const hub = new Hub({ store: r.store, dataDir: tmp("hub"), listen: [{ host: "127.0.0.1", port: 0 }], hostCli: "", lead: false, pushDelayMs: 5, phones: { url: null, ready: false, hint: null }, processFactory: factory, gh: r.gh, githubBase: r.base, pushSender: async () => "sent" });
    const [bound] = await hub.start();
    stop = () => hub.stop();
    const url = `ws://127.0.0.1:${bound!.port}/ws`;
    const owner = await WsClient.connect(url);
    const w = await owner.join(r.store.createInvite({ name: "Alice", hubOwner: true }, now).code);
    const dev = await WsClient.connect(url);
    await dev.join(r.store.createInvite({ name: "Bob", grants: [] }, now).code);
    const card = async (state: string | undefined) => (await owner.next("hub.projects", (m) => (m.projects as { setup?: string }[])[0]?.setup === state)).projects as Record<string, unknown>[];
    return { ...r, hub, hosts, url, owner, dev, token: w.token as string, card };
  }
  const start = async (s: Awaited<ReturnType<typeof setup>>, name = "Game") => {
    const c = await s.owner.request({ type: "hub.setup.check", name });
    const p = await s.owner.request({ type: "hub.setup.start", name, root: c.root as string });
    expect(p).toMatchObject({ type: "hub.project", projectId: name.toLowerCase() });
    return s.store.project(p.projectId as string)!;
  };

  it("goes from the form to a ready project, seen only by the hub owner until then", async () => {
    const s = await setup();
    for (const m of [{ type: "hub.setup.start", name: "X", root: join(s.place, "X") }, { type: "hub.github" }, { type: "hub.setup.check", name: "X" }]) expect(await s.dev.request(m)).toMatchObject({ type: "error", code: "not_allowed" });
    const p = await start(s);
    expect(await s.card("setting-up")).toMatchObject([{ id: "game", setup: "setting-up" }]);
    const bob = s.store.people().find((x) => x.name === "Bob")!;
    expect(await s.owner.request({ type: "hub.access.set", personId: bob.id, projectId: p.id, role: "developer" })).toMatchObject({ type: "ok" });
    expect(await s.dev.request({ type: "hub.open", projectId: p.id })).toMatchObject({ type: "error", code: "not_found" });

    expect(await s.owner.request({ type: "hub.open", projectId: p.id })).toMatchObject({ type: "hub.ready" });
    const host = s.hosts.get(p.id)!;
    expect(host.sent[0]).toMatchObject({ setup: { name: "Game", phase: "discuss" } });
    const g = choice(CARD);
    host.say({ type: "setup.confirmed", card: CARD, github: g });
    host.say({ type: "setup.confirmed", card: CARD, github: null }); // a second one changes nothing
    expect(await s.owner.request({ type: "hub.open", projectId: p.id })).toMatchObject({ type: "error", code: "unavailable", message: expect.stringContaining("being created") });
    await s.card("writing-docs");
    expect(host.starts).toBe(2);
    expect(host.sent.filter((m) => m.type === "init")[1]).toMatchObject({ setup: { phase: "write", github: g } });
    const v = (await s.owner.next("hub.view", (m) => (m.view as { projects: { setup?: string }[] }).projects[0]?.setup === "writing-docs")).view as { projects: { progress: { steps: { state: string }[] } }[] };
    expect(v.projects[0]!.progress.steps.every((x) => x.state === "done")).toBe(true);
    host.say({ type: "setup.done" });
    await s.card(undefined);
    expect(await s.dev.request({ type: "hub.open", projectId: p.id })).toMatchObject({ type: "hub.ready" });
  }, 30_000);

  it("keeps an app before 2.3 out of a project being set up, and tells it to update", async () => {
    const s = await setup();
    const p = await start(s);
    const old = await WsClient.connect(s.url);
    expect(await old.hello(s.token, "2.2")).toMatchObject({ type: "hub.welcome" });
    expect(await old.request({ type: "hub.open", projectId: p.id })).toMatchObject({ type: "error", code: "not_allowed", message: expect.stringContaining("update the Huddle app") });
  });

  it("shows a failed step, retries it with a new name, and opens before the docs are done", async () => {
    const s = await setup();
    await s.gh(["repo", "create", "alice/game_app", "--private"]);
    const p = await start(s);
    await s.owner.request({ type: "hub.open", projectId: p.id });
    const g = choice(CARD);
    s.hosts.get(p.id)!.say({ type: "setup.confirmed", card: CARD, github: g });
    await s.card("failed");
    expect(await s.owner.request({ type: "hub.setup.cancel", projectId: p.id })).toMatchObject({ type: "error", code: "conflict" });
    expect(await s.owner.request({ type: "hub.setup.open", projectId: p.id })).toMatchObject({ type: "error", code: "conflict" });
    expect(await s.owner.request({ type: "hub.setup.retry", projectId: p.id, github: { ...g, repos: { ...g.repos, app: "game_phone" } } })).toMatchObject({ type: "ok" });
    await s.card("writing-docs");
    expect(await s.owner.request({ type: "hub.setup.open", projectId: p.id })).toMatchObject({ type: "ok" });
    await s.card(undefined);
  }, 30_000);

  it("cancels: a folder with only the hub's files goes, one with the owner's stays", async () => {
    const s = await setup();
    const p = await start(s);
    await s.owner.request({ type: "hub.open", projectId: p.id });
    expect(await s.owner.request({ type: "hub.setup.cancel", projectId: p.id })).toMatchObject({ type: "hub.setup.cancelled", keptFolder: null });
    await expect.poll(() => existsSync(p.root) || existsSync(p.dataDir), { timeout: 10_000 }).toBe(false);
    const q = await start(s); // the same name again, from the start
    expect(q).toMatchObject({ id: "game", root: p.root });
    await s.owner.request({ type: "hub.open", projectId: q.id });
    writeFileSync(join(q.root, "mine.txt"), "x");
    expect(await s.owner.request({ type: "hub.setup.cancel", projectId: q.id })).toMatchObject({ keptFolder: q.root });
    await expect.poll(() => existsSync(q.dataDir), { timeout: 10_000 }).toBe(false);
    expect(readFileSync(join(q.root, "mine.txt"), "utf8")).toBe("x");
    expect(s.store.projects()).toEqual([]);
  }, 30_000);

  it("publishes a local project from its card, and tells the lead", async () => {
    const s = await setup();
    const p = await start(s);
    await s.owner.request({ type: "hub.open", projectId: p.id });
    const host = s.hosts.get(p.id)!;
    host.say({ type: "setup.confirmed", card: CARD, github: null });
    await s.card("writing-docs");
    host.say({ type: "setup.done" });
    await s.card(undefined);
    expect(s.hub.view().projects[0]).toMatchObject({ localOnly: true });
    expect(await s.owner.request({ type: "hub.project.publish", projectId: p.id, github: { ...choice(CARD), repos: {} } })).toMatchObject({ type: "error", code: "bad_message" });
    expect(await s.owner.request({ type: "hub.project.publish", projectId: p.id, github: choice(CARD) })).toMatchObject({ type: "ok" });
    await expect.poll(() => s.store.project(p.id)!.localOnly, { timeout: 20_000 }).toBe(false);
    expect(readFileSync(join(p.dataDir, "pending-events.json"), "utf8")).toContain("published this project to GitHub");
    expect(s.hub.view().projects[0]!.localOnly).toBeUndefined();
  }, 30_000);
});
