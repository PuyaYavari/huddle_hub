// Every test file: the hosts' data (dataDirFor) goes to a temporary folder, not the machine's real
// Huddle folder. Host processes the tests start inherit it.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HUDDLE_HOME = mkdtempSync(join(tmpdir(), "huddle-test-home-"));
