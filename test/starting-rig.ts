// What the hub 0004 tests share: a setup card, a fake gh over bare repositories, a starter on
// temporary folders.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultRepos, type GithubChoice, type SetupCard } from "@huddle/protocol";
import { ProjectStarter, type GhRunner } from "../src/starting.js";
import { HubStore } from "../src/store.js";

export const tmp = (p: string) => realpathSync.native(mkdtempSync(join(tmpdir(), `huddle-start-${p}-`)));
export const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export const CARD: SetupCard = {
  goal: "A daily puzzle game | with {{NAME}} and $& in it",
  users: "Commuters",
  layout: "multi",
  projects: [
    { name: "Backend", folder: "backend", role: "The API | scores", stack: "Kotlin" },
    { name: "App", folder: "app", role: "The phone app", stack: "" },
  ],
  decisions: ["Android first"],
  undecided: ["Accounts"],
};
export const ONE: SetupCard = { ...CARD, layout: "single", projects: [CARD.projects[0]!] };
export const choice = (card: SetupCard, name = "Game"): GithubChoice => ({ account: "alice", visibility: "private", ...defaultRepos(name, card.projects.map((p) => p.folder), card.layout) });

/** gh with bare repositories under `base`; `fail` breaks the next matching call once. */
function fakeGh(base: string) {
  const calls: string[][] = [];
  const state = { fail: null as RegExp | null, login: true };
  const gh: GhRunner = async (args) => {
    calls.push(args);
    const line = args.join(" ");
    if (!state.login) return { code: 4, out: "", err: "To get started with GitHub CLI, please run: gh auth login" };
    if (state.fail?.test(line)) {
      state.fail = null;
      return { code: 1, out: "", err: "HTTP 502: Bad gateway" };
    }
    if (line.startsWith("api user ")) return { code: 0, out: "alice", err: "" };
    if (line.startsWith("api user/orgs")) return { code: 0, out: "acme\nbeta", err: "" };
    if (args[0] === "api") return existsSync(join(base, `${args[1]!.slice("repos/".length)}.git`)) ? { code: 0, out: "x", err: "" } : { code: 1, out: "", err: "gh: Not Found (HTTP 404)" };
    if (args[0] === "repo" && args[1] === "create") {
      const dir = join(base, `${args[2]}.git`);
      mkdirSync(dir, { recursive: true });
      git(dir, "init", "-q", "--bare", "-b", "master");
      return { code: 0, out: "", err: "" };
    }
    throw new Error(`unexpected gh ${line}`);
  };
  return { gh, calls, state };
}

export function starter(extra: { place?: string } = {}) {
  const store = new HubStore(":memory:");
  const base = tmp("github").replace(/\\/g, "/");
  const fake = fakeGh(base);
  const make = () => new ProjectStarter({ store, gh: fake.gh, githubBase: base, changed: () => {}, log: () => {}, now: () => new Date() });
  const place = extra.place ?? tmp("place");
  store.setSetting("place", place);
  return { store, base, place, ...fake, s: make(), make };
}
export const ready = async () => {};
export const steps = (r: { store: HubStore }, id: string) => r.store.setupOf(id)!.steps.map((x) => `${x.key} ${x.state}`);

/** Every text file the creation wrote, by path. */
export function texts(dir: string, rel = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(join(dir, rel))) {
    if (f === ".git") continue;
    const p = rel ? `${rel}/${f}` : f;
    if (statSync(join(dir, p)).isDirectory()) Object.assign(out, texts(dir, p));
    else out[p] = readFileSync(join(dir, p), "utf8");
  }
  return out;
}
