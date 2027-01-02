// The files of a new project (hub 0004 decision 2), from templates/: "multi" (a root plus a
// repository per project) and "single". Docs and structure only, no code.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { safeName, type GithubChoice, type SetupCard } from "@huddle/protocol";

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), "..", "templates");

/** Fills {{PLACEHOLDERS}} in one pass, so a value that looks like one stays as it is. */
function fill(file: string, values: Record<string, string>): string {
  const text = readFileSync(join(TEMPLATES, file), "utf8").replace(/\r\n/g, "\n");
  return text.replace(/\{\{([A-Z_]+)\}\}/g, (_, key: string) => {
    if (!(key in values)) throw new Error(`${file}: no value for ${key}`);
    return values[key]!;
  });
}

const line = (s: string) => s.replace(/\s+/g, " ").trim();
const cell = (s: string) => line(s).replace(/\|/g, "\\|");
const list = (items: string[], none: string) => (items.length ? items.map((i) => `- ${line(i)}`).join("\n") : none);
const TBD = "To be decided";

export function write(dir: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

/** Before the setup is confirmed: just enough for the lead's session and a first commit. */
export function seedFiles(name: string): Record<string, string> {
  return { "CLAUDE.md": `# ${line(name)}\n\nA new project that is being set up in Huddle. Its structure and docs are created when its owner confirms the setup.\n` };
}

const IGNORE = "CLAUDE.local.md\n";
const HUDDLE_JSON = JSON.stringify({ commands: {}, handOnMinutes: 60, ageLimitMinutes: 15 }, null, 2) + "\n";

function common(name: string, card: SetupCard, github: GithubChoice | null, githubBase: string): Record<string, string> {
  return {
    NAME: line(name),
    GOAL: card.goal.trim(),
    USERS: card.users.trim() || TBD,
    DECISIONS: list(card.decisions, "None yet."),
    UNDECIDED: list(card.undecided, "- Nothing noted."),
    DISCUSS: fill("parts/discuss.md", {}).trimEnd(),
    COMMIT_LINK: github ? `\`${githubBase}/${github.account}/${card.layout === "single" ? github.root : "<repo>"}/commit/<full hash>\`` : "the commit's page, once the project is on GitHub",
    ROOT_URL: github ? ` (\`${githubBase}/${github.account}/${github.root}\`)` : "",
  };
}

/** One sub-project's own repository. */
export function projectFiles(name: string, card: SetupCard, folder: string): Record<string, string> {
  const p = card.projects.find((x) => x.folder === folder)!;
  const siblings = card.projects.filter((x) => x !== p).map((x) => `\`../${x.folder}\` (${line(x.role)})`);
  const v = { NAME: line(name), PROJECT: line(p.name), ROLE: line(p.role), STACK: line(p.stack) || `${TBD}.`, SIBLINGS: siblings.join("; ") || "none yet" };
  return {
    "CLAUDE.md": fill("multi/project/CLAUDE.md", v),
    "README.md": fill("multi/project/README.md", v),
    "features/README.md": fill("multi/project/features/README.md", v),
    ".gitignore": IGNORE,
  };
}

/** The root repository, or the only one. */
export function rootFiles(name: string, card: SetupCard, github: GithubChoice | null, githubBase: string): Record<string, string> {
  const v = common(name, card, github, githubBase);
  if (card.layout === "single") {
    const p = card.projects[0]!;
    const s = { ...v, ROLE: line(p.role), STACK: line(p.stack) || `${TBD}.` };
    return { "CLAUDE.md": fill("single/CLAUDE.md", s), "README.md": fill("single/README.md", s), "features/README.md": fill("single/features/README.md", s), "huddle.json": HUDDLE_JSON, ".gitignore": IGNORE };
  }
  const workspace = `${safeName(name)}.code-workspace`;
  const m = {
    ...v,
    WORKSPACE: workspace,
    PROJECT_ROWS: card.projects.map((p) => `| \`${p.folder}/\` | ${cell(p.role)} | ${cell(p.stack) || TBD} | \`${p.folder}/CLAUDE.md\` |`).join("\n"),
    PROJECT_LINES: card.projects.map((p) => `| [${p.folder}/](${p.folder}) | ${cell(p.role)} |`).join("\n"),
    PROJECT_LOGS: card.projects.map((p) => `\`../${p.folder}/features/\` (${line(p.name)})`).join(", "),
  };
  return {
    "CLAUDE.md": fill("multi/root/CLAUDE.md", m),
    "README.md": fill("multi/root/README.md", m),
    "features/README.md": fill("multi/root/features/README.md", m),
    "huddle.json": HUDDLE_JSON,
    ".gitignore": IGNORE,
    [workspace]:
      JSON.stringify(
        {
          folders: [{ name: `${line(name)} (root)`, path: "." }, ...card.projects.map((p) => ({ name: line(p.name), path: p.folder }))],
          // Each project appears as its own folder; don't show it twice under the root.
          settings: { "files.exclude": Object.fromEntries(card.projects.map((p) => [p.folder, true])) },
        },
        null,
        2,
      ) + "\n",
  };
}
