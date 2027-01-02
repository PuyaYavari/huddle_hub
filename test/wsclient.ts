// A scripted WebSocket client for the tests: sends messages and waits for replies, for the hub
// (HubMessage) and for a project's host behind it (HostMessage).
import { newId, PROTOCOL_VERSION } from "@huddle/protocol";
import { WebSocket } from "ws";

type Msg = { type: string; id: string; replyTo?: string } & Record<string, unknown>;

export class WsClient {
  readonly ws: WebSocket;
  readonly received: Msg[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  readonly opened: Promise<void>;
  private waiters: { match: (m: Msg) => boolean; resolve: (m: Msg) => void }[] = [];

  constructor(url: string, headers?: Record<string, string>) {
    this.ws = new WebSocket(url, headers ? { headers } : {});
    this.opened = new Promise((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", reject);
      this.ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    });
    this.closed = new Promise((resolve) => this.ws.once("close", (code, reason) => resolve({ code, reason: reason.toString() })));
    this.ws.on("message", (data) => {
      const m = JSON.parse(data.toString()) as Msg;
      this.received.push(m);
      const i = this.waiters.findIndex((w) => w.match(m));
      if (i >= 0) this.waiters.splice(i, 1)[0]!.resolve(m);
    });
  }

  static async connect(url: string, headers?: Record<string, string>): Promise<WsClient> {
    const c = new WsClient(url, headers);
    await c.opened;
    return c;
  }

  send(message: Record<string, unknown>): string {
    const id = (message.id as string) ?? newId();
    this.ws.send(JSON.stringify({ id, ...message }));
    return id;
  }

  next(type: string, match: (m: Msg) => boolean = () => true, timeoutMs = 30_000): Promise<Msg> {
    const test = (m: Msg) => m.type === type && match(m);
    const i = this.received.findIndex(test);
    if (i >= 0) return Promise.resolve(this.received.splice(i, 1)[0]!);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${type} within ${timeoutMs} ms`)), timeoutMs);
      this.waiters.push({
        match: test,
        resolve: (m) => {
          clearTimeout(timer);
          const j = this.received.indexOf(m);
          if (j >= 0) this.received.splice(j, 1);
          resolve(m);
        },
      });
    });
  }

  /** Sends a request; resolves with the reply to it (whatever its type). */
  request(message: Record<string, unknown>, timeoutMs = 20_000): Promise<Msg> {
    const id = this.send(message);
    const i = this.received.findIndex((m) => m.replyTo === id);
    if (i >= 0) return Promise.resolve(this.received.splice(i, 1)[0]!);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply to ${String(message.type)} within ${timeoutMs} ms`)), timeoutMs);
      this.waiters.push({
        match: (m) => m.replyTo === id,
        resolve: (m) => {
          clearTimeout(timer);
          const j = this.received.indexOf(m);
          if (j >= 0) this.received.splice(j, 1);
          resolve(m);
        },
      });
    });
  }

  hello(token: string, version = PROTOCOL_VERSION): Promise<Msg> {
    return this.request({ type: "hello", version, token, client: { name: "test", version: "0.0.0" } });
  }

  join(code: string): Promise<Msg> {
    return this.request({ type: "join", version: PROTOCOL_VERSION, code, client: { name: "test", version: "0.0.0" } });
  }

  close(): void {
    this.ws.close();
  }
}
