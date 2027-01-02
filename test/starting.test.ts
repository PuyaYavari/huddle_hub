// Hub 0004 tests: the form's checks, both template sets, local and GitHub creation with real git and
// a fake gh, a failure at every step and its retry, a hub stop halfway, publishing later. Each test
// has its own folders and store, so they run side by side (starting git is slow on Windows).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ProjectStarter } from "../src/starting.js";
import { HubError, HubStore } from "../src/store.js";
import { CARD, choice, git, ONE, ready, starter, steps, texts, tmp } from "./starting-rig.js";

vi.setConfig({ testTimeout: 60_000 });

describe.concurrent("the form", () => {
  it("suggests the last place, else where most projects are, and a safe folder name", async () => {
    const r = starter();
    expect(await r.s.check("Köşe Oyunu")).toEqual({ root: join(r.place, "Kose-Oyunu"), problem: null });
    const store = new HubStore(":memory:");
    const s = new ProjectStarter({ store, gh: r.gh, changed: () => {}, log: () => {}, now: () => new Date() });
    for (const [i, d] of ["one", "two"].entries()) store.addProject({ id: `p${i}`, name: d, root: join(r.place, d), dataDir: "x" }, new Date());
    store.addProject({ id: "other", name: "o", root: join(tmp("else"), "o"), dataDir: "x" }, new Date());
    expect((await s.check("Game")).root).toBe(join(r.place, "Game"));
    expect((await s.check("One", join(r.place, "ONE"))).problem).toMatch(/already a project/);
  });

  it("says what's wrong with a folder before anything is made", async () => {
    const r = starter();
    mkdirSync(join(r.place, "full"));
    writeFileSync(join(r.place, "full", "mine.txt"), "x");
    mkdirSync(join(r.place, "empty"));
    const repo = tmp("repo");
    git(repo, "init", "-q");
    expect((await r.s.check("Full")).problem).toMatch(process.platform === "win32" ? /isn't empty.*existing project/ : /.*/);
    expect((await r.s.check("x", join(r.place, "full"))).problem).toMatch(/isn't empty/);
    expect((await r.s.check("x", join(r.place, "full", "mine.txt"))).problem).toMatch(/a file/);
    expect((await r.s.check("x", join(repo, "sub"))).problem).toMatch(/inside another repository/);
    expect((await r.s.check("x", "games")).problem).toMatch(/full path/);
    expect((await r.s.check("x", join(r.place, "empty"))).problem).toBeNull();
    await expect(r.s.start("Full", join(r.place, "full"))).rejects.toThrow(HubError);
    expect(r.store.projects()).toEqual([]);
  });

  it("lists the GitHub accounts, or says why GitHub can't be used", async () => {
    const r = starter();
    expect(await r.s.github()).toEqual({ ready: true, reason: null, accounts: ["alice", "acme", "beta"] });
    r.state.login = false;
    expect(await r.s.github()).toMatchObject({ ready: false, reason: expect.stringContaining("gh auth login") });
  });
});

describe.concurrent("creating", () => {
  it("makes a local root with its projects, every placeholder filled, and it clones whole", async () => {
    const r = starter();
    const p = await r.s.start("Game", join(r.place, "Game"));
    expect(p).toMatchObject({ id: "game", setup: "setting-up", localOnly: false });
    expect(await r.s.create(p.id, CARD, null, ready)).toBe(true);
    const files = texts(p.root);
    expect(Object.keys(files).sort()).toEqual(
      [".gitignore", ".gitmodules", "CLAUDE.md", "Game.code-workspace", "README.md", "features/README.md", "huddle.json", ...["app", "backend"].flatMap((f) => [".gitignore", "CLAUDE.md", "README.md", "features/README.md"].map((x) => `${f}/${x}`))].sort(),
    );
    for (const [f, t] of Object.entries(files)) expect(t.replace(CARD.goal, ""), f).not.toMatch(/\{\{|undefined/);
    expect(files["CLAUDE.md"]).toContain(CARD.goal);
    expect(files["CLAUDE.md"]).toContain("| `backend/` | The API \\| scores | Kotlin |");
    expect(files["CLAUDE.md"]).toContain("No code before the feature's documents are agreed");
    expect(JSON.parse(files["huddle.json"]!)).toMatchObject({ commands: {} });
    expect(JSON.parse(files["Game.code-workspace"]!).folders).toHaveLength(3);
    for (const dir of [p.root, join(p.root, "app"), join(p.root, "backend")]) expect(git(dir, "status", "--porcelain")).toBe("");
    expect(git(p.root, "submodule", "status").split("\n")).toHaveLength(2);
    expect(r.calls).toEqual([]);
    expect(r.store.project(p.id)).toMatchObject({ localOnly: true });
    const clone = tmp("clone");
    git(clone, "-c", "protocol.file.allow=always", "clone", "-q", "--recurse-submodules", p.root, "c");
    expect(existsSync(join(clone, "c", "app", "CLAUDE.md"))).toBe(true);
  });

  it("makes a single repository from the smaller set", async () => {
    const r = starter();
    const p = await r.s.start("Game", join(r.place, "Game"));
    const g = choice(ONE);
    expect(await r.s.create(p.id, ONE, g, ready)).toBe(true);
    const files = texts(p.root);
    expect(Object.keys(files).sort()).toEqual([".gitignore", "CLAUDE.md", "README.md", "features/README.md", "huddle.json"]);
    for (const [f, t] of Object.entries(files)) expect(t.replace(ONE.goal, ""), f).not.toMatch(/\{\{|undefined|submodule/);
    expect(r.store.setupOf(p.id)!.created).toEqual(["alice/Game"]);
  });

  it("puts everything on GitHub, and a clone from there is whole", async () => {
    const r = starter();
    const p = await r.s.start("Game", join(r.place, "Game"));
    expect(await r.s.create(p.id, CARD, choice(CARD), ready)).toBe(true);
    expect(r.store.setupOf(p.id)!.created).toEqual(["alice/game_backend", "alice/game_app", "alice/Game_Root"]);
    expect(r.calls.filter((c) => c[1] === "create").every((c) => c[3] === "--private")).toBe(true);
    expect(readFileSync(join(p.root, ".gitmodules"), "utf8")).toContain(`${r.base}/alice/game_app.git`);
    const clone = tmp("clone");
    git(clone, "-c", "protocol.file.allow=always", "clone", "-q", "--recurse-submodules", `${r.base}/alice/Game_Root.git`, "c");
    expect(existsSync(join(clone, "c", "backend", "CLAUDE.md"))).toBe(true);
    expect(git(p.root, "status", "-sb")).toBe("## master...origin/master");
  });

  it("stops at a taken name before making anything, and goes on with another or local only", async () => {
    const r = starter();
    const p = await r.s.start("Game", join(r.place, "Game"));
    const g = choice(CARD);
    await r.gh(["repo", "create", "alice/game_app", "--private"]);
    expect(await r.s.create(p.id, CARD, g, ready)).toBe(false);
    expect(steps(r, p.id)[0]).toBe("check failed");
    expect(r.store.setupOf(p.id)!.steps[0]!.error).toContain("alice/game_app is on GitHub already");
    expect(existsSync(join(p.root, "backend"))).toBe(false);
    expect(await r.s.create(p.id, CARD, { ...g, repos: { ...g.repos, app: "game_phone" } }, ready)).toBe(true);
    expect(git(join(r.base, "alice/game_app.git"), "for-each-ref")).toBe(""); // someone else's: never pushed to

    const q = await r.s.start("Two", join(r.place, "Two"));
    const h = choice(CARD, "Two");
    await r.gh(["repo", "create", "alice/two_app", "--private"]);
    expect(await r.s.create(q.id, CARD, h, ready)).toBe(false);
    expect(await r.s.create(q.id, CARD, null, ready)).toBe(true);
    expect(git(q.root, "remote")).toBe("");
  });

  it.each(["repo create alice/game_backend", "repo create alice/game_app", "repo create alice/Game_Root"])("carries on after '%s' failed, making nothing twice", async (what) => {
    const r = starter();
    const p = await r.s.start("Game", join(r.place, "Game"));
    const g = choice(CARD);
    r.state.fail = new RegExp(what);
    expect(await r.s.create(p.id, CARD, g, ready)).toBe(false);
    const made = r.store.setupOf(p.id)!.created;
    if (made.length) {
      expect(() => r.s.create(p.id, CARD, null, ready)).toThrow(/try again/);
      expect(() => r.s.create(p.id, CARD, { ...g, repos: { ...g.repos, backend: "other" } }, ready)).toThrow(/can't change/);
      expect(() => r.s.create(p.id, CARD, { ...g, account: "acme" }, ready)).toThrow(/can't change/);
    }
    expect(await r.s.create(p.id, CARD, g, ready)).toBe(true);
    const names = r.calls.filter((c) => c[1] === "create").map((c) => c[2]);
    expect(names.filter((n) => n !== what.split(" ")[2])).toHaveLength(2); // the others once
    expect(git(p.root, "rev-list", "--count", "HEAD")).toBe("2");
    expect(git(join(p.root, "app"), "rev-list", "--count", "HEAD")).toBe("1");
  });

  it("can be tried again after the hub stopped halfway", async () => {
    const r = starter();
    const p = await r.s.start("Game", join(r.place, "Game"));
    const seen = r.store.setupOf(p.id)!;
    r.store.saveSetup(p.id, { ...seen, card: CARD, steps: [{ key: "local:backend", label: "x", state: "running" }, { key: "root", label: "y", state: "waiting" }] });
    r.store.setSetup(p.id, "creating");
    const again = r.make();
    again.recover();
    expect(r.store.project(p.id)!.setup).toBe("failed");
    expect(r.store.setupOf(p.id)!.steps[0]).toMatchObject({ state: "failed", error: "the hub stopped during this step" });
    expect(await again.create(p.id, CARD, null, ready)).toBe(true);
  });
});

describe.concurrent("publishing later", () => {
  it("creates the repositories, points the root to them, and retries without making anything twice", async () => {
    const r = starter();
    const p = await r.s.start("Game", join(r.place, "Game"));
    await r.s.create(p.id, CARD, null, ready);
    // Work since then, committed in a sub-project and recorded in the root, and something uncommitted.
    writeFileSync(join(p.root, "app", "main.txt"), "1");
    git(join(p.root, "app"), "add", ".");
    git(join(p.root, "app"), "commit", "-qm", "work");
    git(p.root, "commit", "-qam", "pointer");
    writeFileSync(join(p.root, "README.md"), "not committed yet");
    expect(r.s.progress(p.id)).toMatchObject({ github: null, folders: ["backend", "app"] });
    const g = choice(CARD);
    r.state.fail = /repo create alice\/Game_Root/;
    expect(await (await r.s.publish(p.id, g, ready)).work).toBe(false);
    expect(steps(r, p.id)).toEqual(["check done", "github:backend done", "github:app done", "address done", "github:root failed"]);
    expect(await (await r.s.publish(p.id, g, ready)).work).toBe(true);
    const clone = tmp("clone");
    git(clone, "-c", "protocol.file.allow=always", "clone", "-q", "--recurse-submodules", `${r.base}/alice/Game_Root.git`, "c");
    expect(readFileSync(join(clone, "c", "app", "main.txt"), "utf8")).toBe("1");
    expect(git(p.root, "status", "--porcelain")).toBe("M README.md");
  });
});
