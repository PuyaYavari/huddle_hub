// Starting a project from a name (hub 0004): the folder and its checks, the creation's steps after
// the owner confirms the setup card, publishing a local project later, and cancelling. Every git
// and GitHub step runs here, never next to the agents, and never through a shell.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { dataDirFor } from "@huddle/host/dist/paths.js";
import { GithubAccount, githubProblem, safeName, type GithubChoice, type SetupCard, type SetupProgress, type SetupStep } from "@huddle/protocol";
import { HubError, type HubStore, type Project, type SetupRow } from "./store.js";
import { projectFiles, rootFiles, seedFiles, write } from "./templates.js";

export interface RunResult {
  code: number;
  out: string;
  err: string;
}
/** Runs `gh` with arguments (tests give a fake). */
export type GhRunner = (args: string[]) => Promise<RunResult>;

function run(file: string, args: string[], cwd?: string, timeout = 120_000): Promise<RunResult> {
  // Nobody sits at the hub: never wait for a password prompt.
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GH_PROMPT_DISABLED: "1" };
  return new Promise((done) => {
    execFile(file, args, { ...(cwd ? { cwd } : {}), env, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (e, out, err) => {
      const code = e ? (typeof e.code === "number" ? e.code : 1) : 0;
      done({ code, out: out.trimEnd(), err: err.trim() || (e && typeof e.code !== "number" ? e.message : "") });
    });
  });
}

export const ghCli: GhRunner = (args) => run("gh", args);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await run("git", args, cwd);
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${(r.err || r.out).slice(-700)}`);
  return r.out;
}
const tryGit = async (cwd: string, ...args: string[]): Promise<string | null> => {
  const r = await run("git", args, cwd);
  return r.code === 0 ? r.out : null;
};

export interface GithubStatus {
  ready: boolean;
  reason: string | null;
  /** The logged-in account first, then its organizations (decision 12). */
  accounts: string[];
}

export interface StarterOptions {
  store: HubStore;
  gh?: GhRunner;
  /** Where the repositories are (tests: a folder of bare repositories). */
  githubBase?: string;
  /** Anything the owner sees changed. */
  changed: () => void;
  log: (level: "info" | "warn", text: string) => void;
  now: () => Date;
}

export class ProjectStarter {
  private readonly gh: GhRunner;
  private readonly base: string;
  /** Projects whose steps are running now. */
  private readonly running = new Map<string, Promise<void>>();
  private stopping = false;

  constructor(private readonly opts: StarterOptions) {
    this.gh = opts.gh ?? ghCli;
    this.base = opts.githubBase ?? "https://github.com";
  }

  private get store(): HubStore {
    return this.opts.store;
  }

  isRunning(projectId: string): boolean {
    return this.running.has(projectId);
  }

  /** The hub is stopping: no new step begins; resolves when the one under way is done. */
  async stop(): Promise<void> {
    this.stopping = true;
    await Promise.allSettled(this.running.values());
  }

  /** After a hub start: creations it was in the middle of can be retried. */
  recover(): void {
    for (const p of this.store.projects()) {
      const s = this.store.setupOf(p.id);
      if (!s) continue;
      const cut = s.steps.find((x) => x.state === "running");
      if (cut) {
        cut.state = "failed";
        cut.error = "the hub stopped during this step";
        this.store.saveSetup(p.id, s);
      }
      if (p.setup === "creating") this.store.setSetup(p.id, "failed");
    }
  }

  // ---- the form --------------------------------------------------------------------

  /** Where new projects go: the place last used, else where most projects are, else Documents (decision 10). */
  private place(): string {
    const saved = this.store.setting("place");
    if (saved) return saved;
    const count = new Map<string, number>();
    for (const p of this.store.projects()) count.set(dirname(resolve(p.root)), (count.get(dirname(resolve(p.root))) ?? 0) + 1);
    const best = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
    return best ?? join(homedir(), "Documents");
  }

  async check(name: string, root?: string): Promise<{ root: string; problem: string | null }> {
    const typed = root?.trim();
    const where = typed || join(this.place(), name.trim() ? safeName(name) : "");
    if (!isAbsolute(where)) return { root: where, problem: "Give the folder's full path." };
    return { root: resolve(where), problem: name.trim() ? await this.problem(resolve(where)) : null };
  }

  private async problem(root: string): Promise<string | null> {
    if (this.store.projects().some((p) => resolve(p.root).toLowerCase() === root.toLowerCase())) return "That folder is already a project.";
    if (existsSync(root)) {
      if (!statSync(root).isDirectory()) return "That is a file, not a folder.";
      if (readdirSync(root).length) return "That folder isn't empty. For a project that exists already, use \"Add an existing project\".";
    }
    let above = dirname(root);
    while (!existsSync(above) && dirname(above) !== above) above = dirname(above);
    if (!existsSync(above)) return `There is no ${above} on the hub's computer.`;
    const inside = await tryGit(existsSync(root) ? root : above, "rev-parse", "--show-toplevel");
    if (inside) return `That folder is inside another repository (${inside}).`;
    if ((await tryGit(above, "-c", "user.useConfigOnly=true", "var", "GIT_AUTHOR_IDENT")) === null) return "git on the hub's computer has no user name and email yet (git config --global user.name / user.email).";
    return null;
  }

  async github(): Promise<GithubStatus> {
    const no = (reason: string): GithubStatus => ({ ready: false, reason, accounts: [] });
    const me = await this.gh(["api", "user", "--jq", ".login"]);
    if (me.code !== 0) {
      if (/ENOENT/.test(me.err)) return no("GitHub's command line (gh) isn't installed on the hub's computer.");
      if (/auth login|401|not logged/i.test(me.err)) return no("The hub's computer isn't logged in to GitHub (gh auth login).");
      return no(`GitHub can't be reached: ${me.err.slice(0, 300)}`);
    }
    const orgs = await this.gh(["api", "user/orgs", "--paginate", "--jq", ".[].login"]);
    const names = [me.out.trim(), ...(orgs.code === 0 ? orgs.out.split(/\r?\n/).map((l) => l.trim()) : [])];
    return { ready: true, reason: null, accounts: [...new Set(names)].filter((n) => GithubAccount.safeParse(n).success).slice(0, 200) };
  }

  // ---- starting and cancelling -------------------------------------------------------

  async start(name: string, folder: string): Promise<Project> {
    if (!isAbsolute(folder)) throw new HubError("bad_message", "give the folder's full path");
    const root = resolve(folder);
    const problem = await this.problem(root);
    if (problem) throw new HubError("conflict", problem);
    mkdirSync(root, { recursive: true });
    await git(root, "init", "-q", "-b", "master");
    write(root, seedFiles(name));
    await git(root, "add", "-A");
    await git(root, "commit", "-q", "-m", "Start the project in Huddle");
    const seedCommit = await git(root, "rev-parse", "HEAD");
    // An earlier project in this folder may have left its data: this one begins clean.
    const base = dataDirFor(root);
    let dataDir = base;
    for (let n = 2; existsSync(dataDir); n++) dataDir = `${base}-${n}`;
    const project = this.store.transaction(() => {
      const p = this.store.addProject({ id: this.store.freeId(name), name, root, dataDir }, this.opts.now());
      this.store.saveSetup(p.id, { kind: "create", seedCommit, card: null, github: null, steps: [], created: [], startedAt: null, finishedAt: null });
      return this.store.setSetup(p.id, "setting-up");
    });
    this.store.setSetting("place", dirname(root));
    return project;
  }

  /** Whether the folder holds exactly what the hub made at the start (decision 5). */
  async untouched(project: Project, seedCommit: string): Promise<boolean> {
    if (!existsSync(project.root)) return false;
    if (readdirSync(project.root).some((f) => f !== ".git" && f !== "CLAUDE.md")) return false;
    const head = await tryGit(project.root, "rev-parse", "HEAD");
    const status = await tryGit(project.root, "status", "--porcelain", "--ignored");
    const refs = await tryGit(project.root, "for-each-ref", "--format=%(objectname) %(refname)");
    return head === seedCommit && status === "" && refs === `${seedCommit} refs/heads/master`;
  }

  /** Deletes a cancelled setup's own folders, once its host has stopped. */
  async deleteFolders(project: Project, root: boolean): Promise<void> {
    for (const dir of [project.dataDir, ...(root ? [project.root] : [])]) {
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch((e: Error) => this.opts.log("warn", `couldn't delete ${dir}: ${e.message}`));
    }
  }

  // ---- the creation --------------------------------------------------------------------

  progress(projectId: string): SetupProgress | null {
    const s = this.store.setupOf(projectId);
    if (!s || !s.steps.length) return null;
    const project = this.store.project(projectId);
    // Publishing later names the projects that are there now; some may have been added by hand.
    const folders = project?.setup === "ready" && project.localOnly ? submoduleFolders(project.root) : s.card?.layout === "multi" ? s.card.projects.map((p) => p.folder) : [];
    return { steps: s.steps, github: s.github, created: s.created, folders };
  }

  /** The owner confirmed (or retries): once `prepare` (the host stopping) is done, runs the steps that aren't done; resolves when all are, or one failed. */
  create(projectId: string, card: SetupCard, github: GithubChoice | null, prepare: () => Promise<void>): Promise<boolean> {
    const before = this.store.setupOf(projectId)!;
    const folders = card.layout === "multi" ? card.projects.map((p) => p.folder) : [];
    this.checkChoice(before, github, folders);
    const steps = [
      ...(github ? [["check", "Check GitHub and the repository names"]] : []),
      ...folders.flatMap((f) => [[`local:${f}`, `Create ${f}/`], ...(github ? [[`github:${f}`, `Put ${github.repos[f]} on GitHub`]] : [])]),
      ["root", card.layout === "multi" ? "Create the root with its projects" : "Create the structure"],
      ...(github ? [["github:root", `Put ${github.root} on GitHub`]] : []),
    ] as [string, string][];
    const s: SetupRow = { ...before, kind: "create", card, github, steps: this.plan(steps, before), startedAt: this.opts.now().toISOString(), finishedAt: null };
    this.store.saveSetup(projectId, s);
    this.store.setSetup(projectId, "creating", github === null);
    const project = this.store.project(projectId)!;
    return this.perform(project, s, prepare, async (key) => {
      if (key === "check") return this.checkNames(s, folders);
      if (key === "root") return this.makeRoot(project, s, folders);
      if (key === "github:root") return this.putOnGithub(projectId, s, project.root, github!.root);
      const [kind, folder] = key.split(/:(.*)/s) as [string, string];
      const dir = join(project.root, folder);
      if (kind === "local") return this.makeProject(project, card, folder, dir);
      return this.putOnGithub(projectId, s, dir, github!.repos[folder]!);
    });
  }

  /** A local project goes to GitHub: its sub-projects, their new addresses, then the root (decision 6). Returns once the choice is checked; `work` is the steps. */
  async publish(projectId: string, github: GithubChoice, prepare: () => Promise<void>): Promise<{ work: Promise<boolean> }> {
    const project = this.store.project(projectId)!;
    const folders = submoduleFolders(project.root);
    if (this.running.has(projectId)) throw new HubError("conflict", "it's being published already");
    const old = this.store.setupOf(projectId);
    if (!old) throw new HubError("conflict", "this project wasn't started here");
    const before: SetupRow = old.kind === "publish" ? old : { ...old, kind: "publish", steps: [], created: [], github: null };
    this.checkChoice(before, github, folders);
    const steps = [
      ["check", "Check GitHub and the repository names"],
      ...folders.map((f) => [`github:${f}`, `Put ${github.repos[f]} on GitHub`]),
      ...(folders.length ? [["address", "Point the root to its projects on GitHub"]] : []),
      ["github:root", `Put ${github.root} on GitHub`],
    ] as [string, string][];
    const s: SetupRow = { ...before, github, steps: this.plan(steps, before), startedAt: this.opts.now().toISOString(), finishedAt: null };
    this.store.saveSetup(projectId, s);
    const work = this.perform(project, s, prepare, async (key) => {
      if (key === "check") return this.checkNames(s, folders);
      if (key === "address") return this.pointToGithub(project.root, github, folders);
      const folder = key.slice("github:".length);
      return folder === "root" ? this.putOnGithub(projectId, s, project.root, github.root) : this.putOnGithub(projectId, s, join(project.root, folder), github.repos[folder]!);
    });
    return { work };
  }

  /** Steps done before stay done; GitHub is always checked again. */
  private plan(steps: [string, string][], before: SetupRow): SetupStep[] {
    const done = new Set(before.steps.filter((x) => x.state === "done" && x.key !== "check").map((x) => x.key));
    return steps.map(([key, label]) => ({ key, label, state: done.has(key) ? "done" : "waiting" }));
  }

  /** What's on GitHub already can't be renamed or given up (decisions 4, 13). */
  private checkChoice(before: SetupRow, github: GithubChoice | null, folders: string[]): void {
    if (github) {
      const problem = githubProblem(github, folders);
      if (problem) throw new HubError("bad_message", problem);
    }
    if (!before.created.length) return;
    if (!github) throw new HubError("conflict", "some repositories are on GitHub already: try again instead of continuing local only");
    const now = new Set([github.root, ...folders.map((f) => github.repos[f]!)].map((n) => `${github.account}/${n}`.toLowerCase()));
    const lost = before.created.find((c) => !now.has(c.toLowerCase()));
    if (lost) throw new HubError("conflict", `${lost} is on GitHub already: its name and account can't change here`);
    for (const key of ["root", ...folders]) {
      const nameIn = (g: GithubChoice | null) => (g ? `${g.account}/${key === "root" ? g.root : g.repos[key]}` : "").toLowerCase();
      const was = nameIn(before.github);
      if (before.created.some((c) => c.toLowerCase() === was) && was !== nameIn(github)) throw new HubError("conflict", `${was} is on GitHub already: its name and account can't change here`);
    }
  }

  private perform(project: Project, s: SetupRow, prepare: () => Promise<void>, step: (key: string) => Promise<void>): Promise<boolean> {
    if (this.running.has(project.id)) throw new HubError("conflict", "it's being created already");
    const work = (async () => {
      await prepare();
      for (const x of s.steps) {
        if (x.state === "done") continue;
        if (this.stopping) return; // `recover` lets it be retried after the next start
        x.state = "running";
        delete x.error;
        this.store.saveSetup(project.id, s);
        this.opts.changed();
        try {
          await step(x.key);
          x.state = "done";
        } catch (e) {
          x.state = "failed";
          x.error = (e as Error).message.slice(0, 1000);
          this.opts.log("warn", `${project.name}: ${x.label} failed: ${x.error}`);
        }
        this.store.saveSetup(project.id, s);
        if (x.state === "failed") break;
      }
      if (s.steps.every((x) => x.state === "done")) {
        s.finishedAt = this.opts.now().toISOString();
        this.store.saveSetup(project.id, s);
      }
    })();
    this.running.set(project.id, work);
    return work
      .finally(() => this.running.delete(project.id))
      .then(
        () => s.steps.every((x) => x.state === "done"),
        (e: Error) => {
          this.opts.log("warn", `${project.name}: ${e.message}`);
          return false;
        },
      );
  }

  // ---- the steps: each can run again without making anything twice --------------------

  private async checkNames(s: SetupRow, folders: string[]): Promise<void> {
    const status = await this.github();
    if (!status.ready) throw new Error(status.reason ?? "GitHub isn't ready");
    const g = s.github!;
    for (const name of [...folders.map((f) => g.repos[f]!), g.root]) {
      const full = `${g.account}/${name}`;
      if (!s.created.includes(full) && (await this.exists(full))) throw new Error(`${full} is on GitHub already: choose another name`);
    }
  }

  private async exists(full: string): Promise<boolean> {
    const r = await this.gh(["api", `repos/${full}`, "--jq", ".full_name"]);
    if (r.code === 0) return true;
    if (/404/.test(r.err)) return false;
    throw new Error(`GitHub can't be asked about ${full}: ${r.err.slice(0, 300)}`);
  }

  /** Only a repository the hub made itself is ever pushed to (decision 4). */
  private async putOnGithub(projectId: string, s: SetupRow, dir: string, name: string): Promise<void> {
    const g = s.github!;
    const full = `${g.account}/${name}`;
    if (!s.created.includes(full)) {
      if (await this.exists(full)) throw new Error(`${full} is on GitHub already: choose another name`);
      const r = await this.gh(["repo", "create", full, `--${g.visibility}`]);
      if (r.code !== 0) throw new Error(`GitHub didn't create ${full}: ${r.err.slice(0, 600)}`);
      s.created.push(full);
      this.store.saveSetup(projectId, s); // at once, so a retry knows it's ours
    }
    const url = this.url(g, name);
    if ((await tryGit(dir, "remote", "get-url", "origin")) === null) await git(dir, "remote", "add", "origin", url);
    else await git(dir, "remote", "set-url", "origin", url);
    // gh's own login, whatever git's credential helper is set to.
    const login = this.base.startsWith("https://") ? ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"] : [];
    const r = await run("git", [...login, "push", "-q", "-u", "origin", "--all"], dir, 300_000);
    if (r.code !== 0) throw new Error(`pushing to ${full} failed: ${r.err.slice(-700)}`);
  }

  private url(g: GithubChoice, name: string): string {
    return `${this.base}/${g.account}/${name}.git`;
  }

  private async commitAll(dir: string, message: string): Promise<void> {
    await git(dir, "add", "-A");
    if ((await git(dir, "status", "--porcelain")) !== "") await git(dir, "commit", "-q", "-m", message);
  }

  private async makeProject(project: Project, card: SetupCard, folder: string, dir: string): Promise<void> {
    mkdirSync(dir, { recursive: true });
    if (!existsSync(join(dir, ".git"))) await git(dir, "init", "-q", "-b", "master");
    write(dir, projectFiles(project.name, card, folder));
    await this.commitAll(dir, "Initial structure: CLAUDE.md, features index");
  }

  private async makeRoot(project: Project, s: SetupRow, folders: string[]): Promise<void> {
    write(project.root, rootFiles(project.name, s.card!, s.github, this.base));
    const there = new Set(submoduleFolders(project.root));
    for (const f of folders) {
      // The folders are repositories already: git takes them over in place.
      if (!there.has(f)) await git(project.root, "submodule", "add", "--", s.github ? this.url(s.github, s.github.repos[f]!) : `./${f}`, f);
    }
    await this.commitAll(project.root, folders.length ? "Workspace root: product docs and projects as submodules" : "Initial structure: CLAUDE.md, features index");
  }

  private async pointToGithub(root: string, g: GithubChoice, folders: string[]): Promise<void> {
    for (const f of folders) await git(root, "submodule", "set-url", "--", f, this.url(g, g.repos[f]!));
    await git(root, "add", "--", ".gitmodules");
    if ((await tryGit(root, "diff", "--cached", "--quiet", "--", ".gitmodules")) === null) await git(root, "commit", "-q", "-m", "Projects are on GitHub: submodule addresses", "--", ".gitmodules");
  }
}

/** The sub-projects a root has now, from its .gitmodules. */
export function submoduleFolders(root: string): string[] {
  const file = join(root, ".gitmodules");
  if (!existsSync(file)) return [];
  return [...readFileSync(file, "utf8").matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]!);
}
