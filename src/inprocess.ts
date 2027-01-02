// For tests only (the app's e2e and service tests): a project whose host runs in the same process
// as the hub, so a test can play the lead (ask questions, send commands, write the overview) on a
// Host it holds, while the app goes through the real hub. Passed to Hub as `processFactory`.
import type { Host } from "@huddle/host/dist/host.js";
import type { HostSetup, HostToHub, HubToHost } from "@huddle/protocol";
import { ProjectProcess, type ProcessOptions } from "./processes.js";
import type { Project } from "./store.js";

export class InProcessProject extends ProjectProcess {
  host: Host | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    project: Project,
    opts: ProcessOptions,
    /**
     * Makes the project's host with the hub's pass key (it must listen on 127.0.0.1, port 0). `setup`
     * is set while the project is being set up, and `toHub` is how that host reaches the hub (host 0010).
     */
    private readonly build: (hubKey: Buffer, setup: HostSetup | undefined, toHub: (m: HostToHub) => void) => Host,
    private readonly stateMs = 100,
  ) {
    super(project, opts);
  }

  protected override launch(): void {
    this.state = "starting";
    this.error = null;
    this.emit("changed");
    const host = this.build(this.opts.key, this.opts.setupFor?.(this.project), (m) => this.handle(m));
    this.host = host;
    host.start().then(
      (bound) => {
        this.handle({ type: "ready", port: bound[0]!.port });
        let last = "";
        const report = () => {
          const s = { ...host.hubState(), busy: false };
          const json = JSON.stringify(s);
          if (json === last) return;
          last = json;
          this.handle({ type: "state", ...s });
        };
        this.timer = setInterval(report, this.stateMs);
        report();
      },
      (e: Error) => {
        this.error = e.message;
        this.exited(1, e.message);
      },
    );
  }

  protected override send(m: HubToHost): void {
    const host = this.host;
    if (!host) return;
    if (m.type === "disconnect") host.disconnectHub(m.hubId, m.reason, m.elsewhere);
    if (m.type === "stop") void this.end(0);
  }

  override kill(): void {
    void this.end(null);
  }

  private async end(code: number | null): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const host = this.host;
    this.host = null;
    await host?.stop();
    this.exited(code, "");
  }
}
