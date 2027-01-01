// The hub's store (hub 0001 decisions 7, 9): people and one device each, invites with grants,
// projects, access with the hub owner owning everything, usage per day, activity.
import { describe, expect, it } from "vitest";
import { HubError, HubStore, slug } from "../src/store.js";

const now = new Date("2027-01-01T12:00:00Z");

function withProject() {
  const s = new HubStore(":memory:");
  const p = s.addProject({ id: "puyacraft", name: "PuyaCraft", root: "D:\\Proj\\PuyaCraft", dataDir: "D:\\data\\pc" }, now);
  return { s, p };
}

describe("HubStore", () => {
  it("makes ids from names, free of removed projects too", () => {
    expect(slug("Puya Craft!")).toBe("puya-craft");
    expect(slug("***")).toBe("project");
    const { s } = withProject();
    expect(s.freeId("PuyaCraft")).toBe("puyacraft-2");
    s.removeProject("puyacraft");
    expect(s.projects()).toEqual([]);
    expect(s.freeId("PuyaCraft")).toBe("puyacraft-2");
  });

  it("refuses a second project on the same folder", () => {
    const { s } = withProject();
    expect(() => s.addProject({ id: "x", name: "x", root: "d:\\proj\\puyacraft", dataDir: "y" }, now)).toThrow(HubError);
  });

  it("redeems an invite once, with its grants; a second invite for the name is a new device", () => {
    const { s } = withProject();
    const inv = s.createInvite({ name: "Adrian", grants: [{ projectId: "puyacraft", role: "developer" }] }, now);
    const r = s.redeemInvite(inv.code, "laptop", now);
    if (!r.ok) throw new Error(r.message);
    expect(r.newDevice).toBe(false);
    expect(s.roleOn(r.person.id, "puyacraft")).toBe("developer");
    expect(s.redeemInvite(inv.code, "laptop", now)).toMatchObject({ ok: false, reason: "bad_code" });
    const again = s.createInvite({ name: "adrian" }, now);
    const r2 = s.redeemInvite(again.code, "desktop", now);
    if (!r2.ok) throw new Error(r2.message);
    expect(r2.newDevice).toBe(true);
    expect(r2.person.id).toBe(r.person.id);
    expect(s.personByToken(r.token)).toEqual({ replaced: true });
    expect(s.personByToken(r2.token)).toMatchObject({ person: { name: "Adrian", device: "desktop" } });
    expect(s.personByToken("nope")).toBeNull();
  });

  it("expires invites and refuses grants to unknown projects", () => {
    const { s } = withProject();
    const inv = s.createInvite({ name: "Late" }, now);
    expect(s.redeemInvite(inv.code, "x", new Date(now.getTime() + 8 * 86_400_000))).toMatchObject({ ok: false, reason: "expired_code" });
    expect(() => s.createInvite({ name: "X", grants: [{ projectId: "nope", role: "owner" }] }, now)).toThrow(/no project/);
  });

  it("gives the hub owner every project and keeps access rows for the others", () => {
    const { s } = withProject();
    const owner = s.redeemInvite(s.createInvite({ name: "Puya", hubOwner: true }, now).code, "pc", now);
    const dev = s.redeemInvite(s.createInvite({ name: "Adrian" }, now).code, "pc", now);
    if (!owner.ok || !dev.ok) throw new Error("join failed");
    expect(s.roleOn(owner.person.id, "puyacraft")).toBe("owner");
    expect(s.roleOn(dev.person.id, "puyacraft")).toBeNull();
    expect(() => s.setAccess(owner.person.id, "puyacraft", "developer")).toThrow(/every project/);
    s.setAccess(dev.person.id, "puyacraft", "owner");
    expect(s.projectsOf(dev.person.id).map((x) => x.role)).toEqual(["owner"]);
    s.setAccess(dev.person.id, "puyacraft", null);
    expect(s.projectsOf(dev.person.id)).toEqual([]);
    expect(s.hubOwner()!.name).toBe("Puya");
  });

  it("signs out on revoke and forgets on remove; the hub owner can't be removed", () => {
    const { s } = withProject();
    const owner = s.redeemInvite(s.createInvite({ name: "Puya", hubOwner: true }, now).code, "pc", now);
    const dev = s.redeemInvite(s.createInvite({ name: "Adrian", grants: [{ projectId: "puyacraft", role: "developer" }] }, now).code, "pc", now);
    if (!owner.ok || !dev.ok) throw new Error("join failed");
    s.revoke(dev.person.id);
    expect(s.personByToken(dev.token)).toBeNull();
    expect(s.roleOn(dev.person.id, "puyacraft")).toBe("developer");
    s.remove(dev.person.id);
    expect(s.person(dev.person.id)).toBeNull();
    expect(s.access()).toEqual([]);
    expect(() => s.remove(owner.person.id)).toThrow(/can't be removed/);
  });

  it("adds usage up per project and day", () => {
    const { s } = withProject();
    s.addUsage("puyacraft", { tokensIn: 10, tokensOut: 5, cost: 0.5 }, now);
    s.addUsage("puyacraft", { tokensIn: 1, tokensOut: 1, cost: 0.25 }, now);
    expect(s.usage(30, now)).toEqual([{ projectId: "puyacraft", day: "2027-01-01", tokensIn: 11, tokensOut: 6, cost: 0.75 }]);
  });

  it("keeps the activity newest first, with names", () => {
    const { s } = withProject();
    const r = s.redeemInvite(s.createInvite({ name: "Puya", hubOwner: true }, now).code, "pc", now);
    if (!r.ok) throw new Error("join failed");
    s.log("join", "Puya joined", { personId: r.person.id }, now);
    s.log("start", "PuyaCraft started", { projectId: "puyacraft" }, now);
    expect(s.activity(10)).toMatchObject([
      { kind: "start", person: null, projectId: "puyacraft" },
      { kind: "join", person: "Puya", projectId: null },
    ]);
  });
  it("pairs one phone per person next to the PC, with codes that expire and work once (hub 0002)", () => {
    const { s } = withProject();
    const inv = s.createInvite({ name: "Adrian" }, now);
    const r = s.redeemInvite(inv.code, "laptop", now);
    if (!r.ok) throw new Error(r.message);
    const late = s.createPairing(r.person.id, now);
    expect(s.redeemPairing(late.code, "Pixel", new Date(now.getTime() + 11 * 60_000))).toMatchObject({ ok: false, reason: "expired_code" });
    const code = s.createPairing(r.person.id, now).code;
    const a = s.redeemPairing(code, "Pixel", now);
    expect(a).toMatchObject({ ok: true, replacedPhone: false });
    expect(s.redeemPairing(code, "Pixel", now)).toMatchObject({ ok: false, reason: "bad_code" });
    if (!a.ok) throw new Error();
    expect(s.personByToken(a.token)).toMatchObject({ device: { kind: "phone", name: "Pixel" } });
    expect(s.personByToken(r.token)).toMatchObject({ device: { kind: "pc" } });
    // A second phone replaces the first; the PC stays.
    const b = s.redeemPairing(s.createPairing(r.person.id, now).code, "Galaxy", now);
    expect(b).toMatchObject({ ok: true, replacedPhone: true });
    expect(s.personByToken(a.token)).toBeNull();
    expect(s.devices(r.person.id).map((d) => [d.kind, d.name])).toEqual([
      ["pc", "laptop"],
      ["phone", "Galaxy"],
    ]);
    expect(s.revokeDevice(r.person.id, "phone")).toBe(true);
    expect(s.personByToken(r.token)).toMatchObject({ device: { kind: "pc" } });
  });
});
