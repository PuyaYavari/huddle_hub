// Phone notifications through Web Push (hub 0002 decisions 4, 7): the VAPID keys are made at the
// first start and kept in the hub's data folder; a subscription the push service no longer knows
// (404/410) is dropped.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import webpush from "web-push";
import type { Logger } from "@huddle/host/dist/log.js";

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** What the phone's service worker shows, and where tapping it leads (client 0007 decision 3). */
export interface PushPayload {
  title: string;
  body: string;
  kind: "questions" | "pc" | "approval" | "planning" | "built" | "stopped";
  projectId: string;
  topicId?: number;
}

export type PushSender = (target: PushTarget, payload: PushPayload) => Promise<"sent" | "gone" | "failed">;

export class Push {
  readonly publicKey: string;
  private readonly privateKey: string;

  constructor(
    dataDir: string,
    private readonly subject: () => string,
    private readonly log: Logger,
  ) {
    const file = join(dataDir, "vapid.json");
    let keys: { publicKey: string; privateKey: string };
    if (existsSync(file)) keys = JSON.parse(readFileSync(file, "utf8")) as typeof keys;
    else {
      keys = webpush.generateVAPIDKeys();
      writeFileSync(file, JSON.stringify(keys, null, 2), { mode: 0o600 });
      log("info", "made the Web Push keys for phone notifications");
    }
    this.publicKey = keys.publicKey;
    this.privateKey = keys.privateKey;
  }

  /** Sends one notification; "gone" when the subscription is no longer valid. */
  readonly send: PushSender = async (target, payload) => {
    try {
      await webpush.sendNotification(target, JSON.stringify(payload), {
        TTL: 6 * 60 * 60,
        urgency: payload.kind === "questions" ? "normal" : "high",
        vapidDetails: { subject: this.subject(), publicKey: this.publicKey, privateKey: this.privateKey },
      });
      return "sent";
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) return "gone";
      this.log("warn", `push failed${status ? ` (${status})` : ""}: ${(e as Error).message.slice(0, 200)}`);
      return "failed";
    }
  };
}
