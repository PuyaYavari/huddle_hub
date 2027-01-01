// A starter huddle.json for a project that has none (product 0004 decision 19): named commands
// and requires guessed from what's in the folder. The owner edits it before it's saved; the
// project's lead commits it.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

type Command = { run: string; cwd?: string; files?: string[] };

/** Folders to look in: the root and its direct subfolders (e.g. PuyaCraft's mod/). */
function places(root: string): string[] {
  const subs = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules")
    .map((d) => d.name);
  return ["", ...subs];
}

export function starterHuddleJson(root: string): string {
  const commands: Record<string, Command> = {};
  const requires: Record<string, string> = {};
  const win = process.platform === "win32";
  for (const rel of places(root)) {
    const dir = join(root, rel);
    const cwd = rel ? { cwd: rel } : {};
    const prefix = rel ? `${rel}-` : "";
    if (existsSync(join(dir, "gradlew")) || existsSync(join(dir, "gradlew.bat"))) {
      const g = win ? "gradlew" : "./gradlew";
      commands[`${prefix}build`] = { run: `${g} build`, ...cwd };
      commands[`${prefix}test`] = { run: `${g} test`, ...cwd, files: ["build/reports/tests/"] };
      requires.java = ">=17";
    }
    const pkgFile = join(dir, "package.json");
    if (existsSync(pkgFile) && statSync(pkgFile).isFile()) {
      let scripts: Record<string, unknown> = {};
      try {
        scripts = ((JSON.parse(readFileSync(pkgFile, "utf8")) as { scripts?: Record<string, unknown> }).scripts ?? {}) as Record<string, unknown>;
      } catch {
        scripts = {};
      }
      for (const s of ["build", "test", "dev", "start"]) if (typeof scripts[s] === "string") commands[`${prefix}${s}`] = { run: `npm run ${s}`, ...cwd };
      requires.node = ">=20";
    }
    if (existsSync(join(dir, "pubspec.yaml"))) {
      commands[`${prefix}test`] = { run: "flutter test", ...cwd };
      commands[`${prefix}build`] = { run: "flutter build apk", ...cwd };
    }
    if (existsSync(join(dir, "pyproject.toml")) || existsSync(join(dir, "requirements.txt"))) {
      commands[`${prefix}test`] ??= { run: "python -m pytest", ...cwd };
      requires.python = ">=3.10";
    }
    if (readdirSync(dir).some((f) => f.endsWith(".csproj") || f.endsWith(".sln"))) {
      commands[`${prefix}build`] ??= { run: "dotnet build", ...cwd };
      commands[`${prefix}test`] ??= { run: "dotnet test", ...cwd };
      requires.dotnet = ">=8";
    }
  }
  return (
    JSON.stringify(
      {
        commands,
        ...(Object.keys(requires).length ? { requires } : {}),
        handOnMinutes: 60,
        ageLimitMinutes: 15,
      },
      null,
      2,
    ) + "\n"
  );
}
