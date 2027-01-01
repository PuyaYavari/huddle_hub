// The starter huddle.json (product 0004 decision 19): what it guesses from a project's folder.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { starterHuddleJson } from "../src/starter.js";

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "huddle-starter-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

describe("starter huddle.json", () => {
  it("runs a uv project's tests through uv, with no python requirement (uv fetches Python)", () => {
    const j = JSON.parse(starterHuddleJson(project({ "bot/pyproject.toml": 'requires-python = ">=3.13"\n', "bot/uv.lock": "" })));
    expect(j.commands["bot-test"]).toEqual({ run: "uv run --frozen pytest", cwd: "bot" });
    expect(j.requires).toBeUndefined();
  });

  it("takes plain Python's version from requires-python, and uses poetry when it's locked", () => {
    expect(JSON.parse(starterHuddleJson(project({ "pyproject.toml": "[project]\nrequires-python = '>= 3.12'\n" }))).requires).toEqual({ python: ">=3.12" });
    const poetry = JSON.parse(starterHuddleJson(project({ "pyproject.toml": "", "poetry.lock": "" })));
    expect(poetry.commands.test.run).toBe("poetry run pytest");
    expect(poetry.requires).toEqual({ python: ">=3.10" });
  });
});
