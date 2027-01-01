import { defineConfig } from "vitest/config";

export default defineConfig({
  // Projects the tests add keep their data in a temporary folder, never in the real %LOCALAPPDATA%\Huddle.
  test: { setupFiles: ["test/setup.ts"] },
});
