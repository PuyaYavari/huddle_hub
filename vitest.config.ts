import { defineConfig } from "vitest/config";

export default defineConfig({
  // Projects the tests add keep their data in a temporary folder, never in the real %LOCALAPPDATA%\Huddle.
  // Most tests run real git and host processes, which a small CI machine starts many times slower than a
  // PC: generous limits (they only matter when something hangs) and few git-heavy tests side by side.
  test: { setupFiles: ["test/setup.ts"], testTimeout: 60_000, hookTimeout: 30_000, maxConcurrency: 3 },
});
