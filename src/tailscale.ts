// The hub's HTTPS address for phones (hub 0002 decisions 6, 12): its MagicDNS name from
// `tailscale status --json`, and whether `tailscale serve` forwards HTTPS to the hub's port.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import type { PhonesSetup } from "@huddle/protocol";

function tailscaleExe(): string {
  const win = "C:\\Program Files\\Tailscale\\tailscale.exe";
  return process.platform === "win32" && existsSync(win) ? win : "tailscale";
}

function run(args: string[]): Promise<string | null> {
  return new Promise((done) => {
    execFile(tailscaleExe(), args, { windowsHide: true, timeout: 10_000 }, (err, out) => done(err ? null : out));
  });
}

/** The command that makes Tailscale forward HTTPS to the hub. */
export function serveCommand(port: number): string {
  return `tailscale serve --bg --https=443 http://127.0.0.1:${port}`;
}

/** Whether a `tailscale serve status --json` forwards to this port. */
export function servesPort(status: unknown, port: number): boolean {
  const web = (status as { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> } | null)?.Web ?? {};
  return Object.values(web).some((site) =>
    Object.values(site.Handlers ?? {}).some((h) => typeof h.Proxy === "string" && new RegExp(`^https?://(127\\.0\\.0\\.1|localhost):${port}/?$`).test(h.Proxy)),
  );
}

export async function detectPhones(port: number, httpsName?: string): Promise<PhonesSetup> {
  let name = httpsName ?? null;
  if (!name) {
    const status = await run(["status", "--json"]);
    try {
      const dns = status ? (JSON.parse(status) as { Self?: { DNSName?: string } }).Self?.DNSName : undefined;
      name = dns ? dns.replace(/\.$/, "") : null;
    } catch {
      name = null;
    }
  }
  if (!name) return { url: null, ready: false, hint: "Tailscale's MagicDNS name wasn't found: is Tailscale running with MagicDNS and HTTPS certificates on? Or start the hub with --https-name." };
  const serve = await run(["serve", "status", "--json"]);
  let ready = false;
  try {
    ready = serve ? servesPort(JSON.parse(serve), port) : false;
  } catch {
    ready = false;
  }
  return { url: `https://${name}/`, ready, hint: ready ? null : `Run once on this computer: ${serveCommand(port)}` };
}
