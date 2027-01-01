// Phones at the hub (hub 0002): pairing from the PC app, a PC and a phone sign-in per person with one
// connection at a time, tickets for the browser's WebSocket, revoking the phone alone, push
// notifications and the phone app at /m/.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROTOCOL_VERSION } from "@huddle/protocol";
import { Hub } from "../src/hub.js";
import type { PushPayload, PushTarget } from "../src/push.js";
import { HubStore } from "../src/store.js";
import { WsClient } from "./wsclient.js";

const hostCli = join(fileURLToPath(new URL(".", import.meta.url)), "..", "node_modules", "@huddle", "host", "dist", "cli.js");
const tmp = (p: string) => mkdtempSync(join(tmpdir(), `huddle-phones-${p}-`));
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "ignore" });

function repo(): string {
  const dir = tmp("repo");
  git(dir, "init", "-q", "-b", "master");
  writeFileSync(join(dir, "README.md"), "hi\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "one");
  git(dir, "remote", "add", "origin", "https://example.invalid/x.git");
  return dir;
}

async function until(cond: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 30));
  }
}

const pair = (c: WsClient, code: string) => c.request({ type: "pair", version: PROTOCOL_VERSION, code, client: { name: "Pixel", version: "0.5.0" } });
const sub = { endpoint: "https://push.example/abc", keys: { p256dh: "p", auth: "a" } };

describe("phones at the hub", () => {
  let hub: Hub;
  let store: HubStore;
  let dataDir: string;
  let ws: string;
  let base: string;
  let pcToken: string;
  let pc: WsClient;
  let phoneToken = "";
  let gone = false;
  const pushes: { target: PushTarget; payload: PushPayload }[] = [];

  beforeAll(async () => {
    dataDir = tmp("data");
    store = new HubStore(join(dataDir, "hub.db"));
    store.addProject({ id: "alpha", name: "Alpha", root: repo(), dataDir: tmp("alpha") }, new Date());
    hub = new Hub({
      store,
      dataDir,
      listen: [{ host: "127.0.0.1", port: 0 }],
      hostCli,
      lead: false,
      pushDelayMs: 20,
      phones: { url: "https://pc.tail.ts.net/", ready: true, hint: null },
      pushSender: async (target, payload) => {
        pushes.push({ target, payload });
        return gone ? "gone" : "sent";
      },
      questionsPushGapMs: 60_000,
    });
    const [bound] = await hub.start();
    ws = `ws://127.0.0.1:${bound!.port}`;
    base = `http://127.0.0.1:${bound!.port}`;
    const inv = store.createInvite({ name: "Alice", hubOwner: true }, new Date());
    pc = await WsClient.connect(`${ws}/ws`);
    const w = await pc.join(inv.code);
    expect(w).toMatchObject({ type: "hub.welcome", device: "pc", phones: { ready: true }, push: { publicKey: "test-key" } });
    pcToken = w.token as string;
  }, 30_000);
  afterAll(async () => {
    await hub.stop();
  }, 30_000);

  it("pairs a phone with a single-use code from the PC app; the PC then shows 'in use on your phone'", async () => {
    const r = await pc.request({ type: "hub.pair.create" });
    expect(r).toMatchObject({ type: "hub.pair" });
    expect(r.url).toBe(`https://pc.tail.ts.net/m/#pair=${encodeURIComponent(r.code as string)}`);
    const wrong = await WsClient.connect(`${ws}/ws`);
    expect(await pair(wrong, "nope-nope")).toMatchObject({ type: "refused" });
    const phone = await WsClient.connect(`${ws}/ws`);
    const w = await pair(phone, r.code as string);
    expect(w).toMatchObject({ type: "hub.welcome", device: "phone", person: { name: "Alice" } });
    expect((w.devices as { kind: string; online: boolean }[]).map((d) => [d.kind, d.online])).toEqual([
      ["pc", false],
      ["phone", true],
    ]);
    phoneToken = w.token as string;
    expect(phoneToken).not.toBe(pcToken);
    expect(await pc.next("refused")).toMatchObject({ reason: "duplicate", elsewhere: "phone", message: "in use on your phone" });
    // Single use.
    const again = await WsClient.connect(`${ws}/ws`);
    expect(await pair(again, r.code as string)).toMatchObject({ type: "refused" });
    phone.close();
  });

  it("keeps both signed in: the phone opens with its token alone, the PC takes over with 'Use here'", async () => {
    const phone = await WsClient.connect(`${ws}/ws`);
    expect(await phone.hello(phoneToken)).toMatchObject({ type: "hub.welcome", device: "phone" });
    pc = await WsClient.connect(`${ws}/ws`);
    expect(await pc.hello(pcToken)).toMatchObject({ type: "hub.welcome", device: "pc" });
    expect(await phone.next("refused")).toMatchObject({ reason: "duplicate", elsewhere: "pc", message: "in use on your PC" });
    // The phone can't make pairing codes.
    const p2 = await WsClient.connect(`${ws}/ws`);
    await p2.hello(phoneToken);
    expect(await p2.request({ type: "hub.pair.create" })).toMatchObject({ type: "error", code: "not_allowed" });
    pc = await WsClient.connect(`${ws}/ws`);
    await pc.hello(pcToken);
  });

  it("gives browsers a single-use ticket for the project, and a phone is never 'local'", async () => {
    const phone = await WsClient.connect(`${ws}/ws`);
    await phone.hello(phoneToken);
    const ready = await phone.request({ type: "hub.open", projectId: "alpha" }, 30_000);
    expect(ready).toMatchObject({ type: "hub.ready", path: "/p/alpha/ws" });
    const ticket = ready.ticket as string;
    expect(ticket).toBeTruthy();
    const p = await WsClient.connect(`${ws}/p/alpha/ws?ticket=${ticket}`);
    const hw = await p.hello("behind-the-hub");
    expect(hw).toMatchObject({ type: "welcome", developer: { name: "Alice" } });
    expect(hw.local).toBeUndefined();
    await expect(WsClient.connect(`${ws}/p/alpha/ws?ticket=${ticket}`)).rejects.toThrow(/401/);
    p.close();
    phone.close();
    pc = await WsClient.connect(`${ws}/ws`);
    await pc.hello(pcToken);
  }, 40_000);

  it("pushes to the phone: PC work always, approvals only when offline, new questions at most once per gap", async () => {
    const phone = await WsClient.connect(`${ws}/ws`);
    await phone.hello(phoneToken);
    expect(await phone.request({ type: "hub.push.subscribe", subscription: sub })).toMatchObject({ type: "ok" });
    phone.close();
    pc = await WsClient.connect(`${ws}/ws`);
    await pc.hello(pcToken);
    const id = store.people()[0]!.id;
    const proc = hub.process("alpha")!;
    proc.emit("notify", { type: "notify", hubIds: [id], kind: "approval", text: "An approval waits" });
    proc.emit("notify", { type: "notify", hubIds: [id], kind: "pc", text: "Run the game on your PC" });
    await until(() => pushes.length >= 1);
    await new Promise((r) => setTimeout(r, 100));
    expect(pushes.map((p) => p.payload.kind)).toEqual(["pc"]);
    expect(pushes[0]).toMatchObject({ target: sub, payload: { title: "Alpha", body: "Run the game on your PC", projectId: "alpha" } });
    // Offline everywhere: approvals and questions push too.
    pc.close();
    await until(() => !hub.view().people[0]!.online);
    proc.emit("notify", { type: "notify", hubIds: [id], kind: "approval", text: "An approval waits" });
    proc.waiting = new Map([[id, 2]]);
    proc.emit("changed");
    proc.waiting = new Map([[id, 3]]);
    proc.emit("changed");
    await until(() => pushes.length >= 3);
    await new Promise((r) => setTimeout(r, 100));
    expect(pushes.map((p) => p.payload.kind)).toEqual(["pc", "approval", "questions"]);
    expect(pushes[2]!.payload.body).toBe("2 questions wait for you");
    // A subscription the push service has dropped is forgotten.
    gone = true;
    proc.emit("notify", { type: "notify", hubIds: [id], kind: "pc", text: "again" });
    await until(() => store.device(id, "phone")?.push === null);
  });

  it("shows agents at work on the card, and tells a connected app when a build is ready (hub 0003)", async () => {
    pc = await WsClient.connect(`${ws}/ws`);
    await pc.hello(pcToken);
    expect(await pc.request({ type: "hub.open", projectId: "alpha" }, 30_000)).toMatchObject({ type: "hub.ready" });
    type Card = { id: string; activity?: string };
    const id = store.people()[0]!.id;
    const proc = hub.process("alpha")!;
    proc.activity = "building";
    proc.emit("changed");
    expect(await pc.next("hub.projects", (m) => (m.projects as Card[]).some((c) => c.id === "alpha" && c.activity === "building"))).toBeTruthy();
    const before = pushes.length;
    proc.emit("notify", { type: "notify", hubIds: [id], kind: "built", text: "0008 is built and ready to try" });
    expect(await pc.next("hub.notice")).toMatchObject({ projectId: "alpha", kind: "built", text: "0008 is built and ready to try" });
    await new Promise((r) => setTimeout(r, 100));
    expect(pushes.length).toBe(before); // connected: a notice in the app, no phone push
    proc.activity = undefined;
    proc.emit("changed");
    expect(await pc.next("hub.projects", (m) => (m.projects as Card[]).every((c) => !c.activity))).toBeTruthy();
    pc.close();
  }, 40_000);

  it("signs out the phone alone, and lists each person's devices for the hub owner", async () => {
    pc = await WsClient.connect(`${ws}/ws`);
    await pc.hello(pcToken);
    const v = await pc.next("hub.view");
    expect((v.view as { people: { devices: { kind: string }[] }[] }).people[0]!.devices.map((d) => d.kind)).toEqual(["pc", "phone"]);
    expect(await pc.request({ type: "hub.device.revoke", kind: "phone" })).toMatchObject({ type: "ok" });
    expect(await pc.next("hub.devices", (m) => (m.devices as unknown[]).length === 1)).toBeTruthy();
    const phone = await WsClient.connect(`${ws}/ws`);
    expect(await phone.hello(phoneToken)).toMatchObject({ type: "refused", reason: "bad_token" });
    // The PC is still signed in.
    expect(await pc.request({ type: "hub.state" })).toMatchObject({ type: "hub.view" });
  });

  it("tells a PC that's not connected what waits for it, without taking the connection", async () => {
    expect((await fetch(`${base}/api/cards`)).status).toBe(401);
    const id = store.people()[0]!.id;
    hub.process("alpha")!.pcWaiting = new Map([[id, 2]]);
    const r = await fetch(`${base}/api/cards`, { headers: { Authorization: `Bearer ${pcToken}` } });
    expect(await r.json()).toMatchObject({ projects: [{ id: "alpha", waitingForPc: 2 }] });
    expect(await pc.request({ type: "hub.state" })).toMatchObject({ type: "hub.view" });
  });

  it("serves the phone app at /m/ once it's published", async () => {
    expect((await fetch(`${base}/m/`)).status).toBe(503);
    const r0 = await fetch(`${base}/m`, { redirect: "manual" });
    expect(r0.status).toBe(301);
    mkdirSync(join(dataDir, "mobile", "assets"), { recursive: true });
    writeFileSync(join(dataDir, "mobile", "index.html"), "<!doctype html><title>Huddle</title>");
    writeFileSync(join(dataDir, "mobile", "assets", "app-1.js"), "console.log(1)");
    const r1 = await fetch(`${base}/m/`);
    expect(r1.status).toBe(200);
    expect(r1.headers.get("cache-control")).toBe("no-cache");
    expect(await r1.text()).toContain("<title>Huddle</title>");
    const r2 = await fetch(`${base}/m/assets/app-1.js`);
    expect(r2.headers.get("content-type")).toContain("text/javascript");
    expect(r2.headers.get("cache-control")).toContain("immutable");
    expect(await (await fetch(`${base}/m/questions`)).text()).toContain("<title>Huddle</title>");
    expect((await fetch(`${base}/m/missing.js`)).status).toBe(404);
    expect((await fetch(`${base}/m/..%2fhub.db`)).status).toBe(404);
  });
});
