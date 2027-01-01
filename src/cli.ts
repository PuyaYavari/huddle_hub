#!/usr/bin/env node
// huddle-hub (hub 0001 decision 5): start, publish-app, adopt, status. Projects, people and access
// are managed from the hub owner's view in the app.
import { cpSync, existsSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { userInfo } from "node:os";
import { parseArgs } from "node:util";
import { AppReleases, KEEP_BUILDS } from "@huddle/host/dist/apps.js";
import { createLogger } from "@huddle/host/dist/log.js";
import { tailscaleIp } from "@huddle/host/dist/net.js";
import { dataRoot } from "@huddle/host/dist/paths.js";
import { adopt } from "./adopt.js";
import { Hub } from "./hub.js";
import { HubError, HubStore } from "./store.js";

const DEFAULT_PORT = 7420;

const USAGE = `Usage:
  huddle-hub start [--port ${DEFAULT_PORT}] [--tailscale-ip <ip> | --local-only] [--owner <name>] [--no-lead] [--https-name <name.ts.net>]
      the first start, with nobody at the hub yet, prints an invite for the hub owner (--owner: their name)
      phones reach the hub over HTTPS through \`tailscale serve\`; --https-name overrides the name asked of Tailscale
  huddle-hub adopt --codebase <dir> [--data <host data dir>] [--name <project name>]
      make a host that ran on its own the hub's project: its data and people are kept (stop it first)
  huddle-hub publish-app [--from <folder>] [--mobile <folder>]
      publish the desktop app built with \`npm run dist\` and the phone app built with \`npm run build:mobile\` in client/
  huddle-hub status                          projects, people and access
Common: --hub-data <dir> (default: a Huddle\\hub folder next to the hosts' data)`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    port: { type: "string" },
    "tailscale-ip": { type: "string" },
    "local-only": { type: "boolean" },
    owner: { type: "string" },
    "no-lead": { type: "boolean" },
    codebase: { type: "string" },
    data: { type: "string" },
    name: { type: "string" },
    from: { type: "string" },
    mobile: { type: "string" },
    "https-name": { type: "string" },
    "hub-data": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const command = positionals[0];
if (values.help || !command) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 1);
}

const hubData = resolve(values["hub-data"] ?? process.env.HUDDLE_HUB_HOME ?? join(dirname(dataRoot()), "hub"));
const hostCli = fileURLToPath(import.meta.resolve("@huddle/host/dist/cli.js"));
const store = new HubStore(join(hubData, "hub.db"));

switch (command) {
  case "start": {
    const port = values.port ? Number(values.port) : DEFAULT_PORT;
    if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`bad port: ${values.port}`);
    const log = createLogger(join(hubData, "hub.log"));
    const listen = [{ host: "127.0.0.1", port }];
    if (!values["local-only"]) {
      const ip = values["tailscale-ip"] ?? (await tailscaleIp());
      if (ip) listen.push({ host: ip, port });
      else log("warn", "Tailscale isn't running (or `tailscale` isn't on the PATH): listening on localhost only");
    }
    if (store.people().length === 0) {
      const name = values.owner ?? userInfo().username;
      const inv = store.createInvite({ name, hubOwner: true }, new Date());
      console.log(`Nobody is at the hub yet. Invite code for the hub owner (${name}): ${inv.code}`);
      console.log(`Single use; expires ${new Date(inv.expiresAt).toLocaleString()}. Enter this computer's address and the code in the Huddle app.`);
    }
    const hub = new Hub({ store, dataDir: hubData, listen, hostCli, lead: !values["no-lead"], log, ...(values["https-name"] ? { httpsName: values["https-name"] } : {}) });
    try {
      await hub.start();
    } catch (e) {
      fail(`couldn't start the hub: ${(e as Error).message}`);
    }
    log("info", `${store.projects().length} project(s): ${store.projects().map((p) => p.id).join(", ") || "none yet"}`);
    let stops = 0;
    const shutdown = () => {
      stops++;
      if (stops > 1) {
        log("warn", "stopping now; unfinished work in the projects is cut off");
        hub.kill();
        process.exit(1);
      }
      log("info", "stopping: each project finishes its current work first (Ctrl+C again to stop now)");
      void hub.stop().then(() => {
        store.close();
        process.exit(0);
      });
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    break;
  }
  case "adopt": {
    if (!values.codebase) fail("give --codebase <the project's root folder>");
    try {
      const r = adopt(store, { codebase: values.codebase, hostCli, ...(values.data ? { dataDir: values.data } : {}), ...(values.name ? { name: values.name } : {}) });
      console.log(`Adopted ${r.project.name} as /p/${r.project.id}/ (data: ${r.project.dataDir}).`);
      for (const p of r.people) console.log(`  ${p.name}: ${p.hubOwner ? "hub owner" : p.role}`);
      if (r.skipped.length) console.log(`  left out (revoked): ${r.skipped.join(", ")}`);
    } catch (e) {
      fail(e instanceof HubError ? e.message : String((e as Error).message ?? e));
    }
    store.close();
    break;
  }
  case "publish-app": {
    const here = dirname(fileURLToPath(import.meta.url));
    const from = resolve(values.from ?? join(here, "..", "..", "client", "release"));
    const mobile = resolve(values.mobile ?? join(here, "..", "..", "client", "out", "mobile"));
    if (!existsSync(from)) fail(`no folder ${from}: build the app first (npm run dist in client/)`);
    try {
      const r = new AppReleases(join(hubData, "app")).publish(from);
      console.log(`Published Huddle ${r.version} (${r.installer}); the last ${KEEP_BUILDS} builds are kept.`);
      console.log(`Connected apps are told within a few seconds if the hub is running. Download page: http://<this machine's Tailscale address>:${DEFAULT_PORT}/download`);
    } catch (e) {
      fail((e as Error).message);
    }
    // The phone app (hub 0002 decision 6): swapped in whole; phones load it the next time they open.
    if (existsSync(join(mobile, "index.html"))) {
      const target = join(hubData, "mobile");
      rmSync(`${target}.new`, { recursive: true, force: true });
      cpSync(mobile, `${target}.new`, { recursive: true });
      rmSync(`${target}.old`, { recursive: true, force: true });
      if (existsSync(target)) renameSync(target, `${target}.old`);
      renameSync(`${target}.new`, target);
      rmSync(`${target}.old`, { recursive: true, force: true });
      console.log(`Published the phone app from ${mobile}: phones load it the next time they open /m/.`);
    } else console.log(`No phone app at ${mobile} (npm run build:mobile in client/): only the desktop app was published.`);
    store.close();
    break;
  }
  case "status": {
    const people = store.people();
    console.log(`Hub data: ${hubData}`);
    console.log("Projects:");
    for (const p of store.projects()) console.log(`  ${p.id}  ${p.name}  ${p.root}${p.alwaysOn ? "  always on" : `  idle stop ${p.idleMinutes} min`}`);
    console.log("People:");
    for (const p of people) {
      const access = store.projectsOf(p.id).map(({ project, role }) => `${project.id}: ${role}`);
      console.log(`  ${p.name}${p.hubOwner ? "  hub owner" : ""}  last seen ${p.lastSeen ?? "never"}  ${access.join(", ")}`);
    }
    store.close();
    break;
  }
  default:
    fail(USAGE);
}
