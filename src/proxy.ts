// Forwarding /p/<project>/… to the project's host on 127.0.0.1 (hub 0001 decision 3): plain HTTP
// (git smart HTTP) piped with node:http, WebSockets by piping the upgraded socket. The hub has
// already checked who it is and their access; it adds the pass and drops any pass the client sent.
import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { PASS_HEADER } from "@huddle/protocol";

/** The client's headers, minus hop-by-hop ones and any pass, plus the hub's pass. */
function forwardHeaders(req: IncomingMessage, pass: string, keepUpgrade: boolean): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    const key = k.toLowerCase();
    if (key === PASS_HEADER) continue;
    if (!keepUpgrade && (key === "connection" || key === "upgrade" || key === "keep-alive")) continue;
    out[key] = v;
  }
  out[PASS_HEADER] = pass;
  return out;
}

export function forwardHttp(req: IncomingMessage, res: ServerResponse, port: number, path: string, pass: string): void {
  const up = request({ host: "127.0.0.1", port, method: req.method, path, headers: forwardHeaders(req, pass, false) }, (r) => {
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain" });
    res.end("the project's host didn't answer\n");
  });
  req.pipe(up);
}

export function forwardUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, port: number, path: string, pass: string): void {
  const up = connect(port, "127.0.0.1", () => {
    const headers = forwardHeaders(req, pass, true);
    const lines = [`${req.method ?? "GET"} ${path} HTTP/1.1`];
    for (const [k, v] of Object.entries(headers)) for (const one of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${one}`);
    up.write(lines.join("\r\n") + "\r\n\r\n");
    if (head.length) up.write(head);
    up.pipe(socket);
    socket.pipe(up);
  });
  const end = () => {
    up.destroy();
    socket.destroy();
  };
  up.on("error", () => {
    if (socket.writable) socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    end();
  });
  socket.on("error", end);
  up.on("close", () => socket.destroy());
  socket.on("close", () => up.destroy());
}
