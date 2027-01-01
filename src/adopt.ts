// Adopting a host that ran on its own (product 0004 decision 7, hub 0001 decisions 5, 6): the
// project keeps its data folder (questions, topics, overview); its people become hub people with
// the same token hashes, so their apps sign in to the hub without a new invite. The host's owner
// becomes the hub owner if the hub has none yet; revoked people are left out.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { dataDirFor } from "@huddle/host/dist/paths.js";
import { HubError, type HubStore, type Project } from "./store.js";

export interface ExportedPerson {
  name: string;
  role: "owner" | "developer";
  tokenHash: string | null;
  lastSeenAt: string | null;
  revoked: boolean;
}

export interface AdoptResult {
  project: Project;
  people: { name: string; role: "owner" | "developer"; hubOwner: boolean }[];
  skipped: string[];
}

export function adopt(store: HubStore, opts: { codebase: string; hostCli: string; dataDir?: string; name?: string }, now = new Date()): AdoptResult {
  const root = resolve(opts.codebase);
  const dataDir = resolve(opts.dataDir ?? dataDirFor(root));
  if (!existsSync(join(dataDir, "huddle.db"))) throw new HubError("not_found", `no host data in ${dataDir}`);
  if (store.projects().some((p) => resolve(p.root).toLowerCase() === root.toLowerCase())) throw new HubError("conflict", `${root} is already a project`);
  const out = execFileSync(process.execPath, [opts.hostCli, "export-people", "--codebase", root, "--data", dataDir], { encoding: "utf8", windowsHide: true });
  const people = (JSON.parse(out) as { people: ExportedPerson[] }).people;
  return store.transaction(() => {
    const name = opts.name ?? basename(root);
    const project = store.addProject({ id: store.freeId(name), name, root, dataDir }, now);
    const result: AdoptResult = { project, people: [], skipped: [] };
    // The owner first, so they become the hub owner when there is none yet.
    for (const p of [...people].sort((a, b) => (a.role === b.role ? 0 : a.role === "owner" ? -1 : 1))) {
      if (p.revoked || !p.tokenHash) {
        result.skipped.push(p.name);
        continue;
      }
      const hubOwner = p.role === "owner" && !store.hubOwner();
      const person = store.importPerson({ name: p.name, hubOwner, tokenHash: p.tokenHash, lastSeen: p.lastSeenAt }, now);
      if (!person.hubOwner) store.setAccess(person.id, project.id, p.role);
      result.people.push({ name: person.name, role: p.role, hubOwner: person.hubOwner });
    }
    store.log("project", `adopted ${name} from ${dataDir} (${result.people.length} people)`, { projectId: project.id }, now);
    return result;
  });
}
