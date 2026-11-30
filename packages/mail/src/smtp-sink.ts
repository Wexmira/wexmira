/**
 * A tiny SMTP server that keeps every message in memory. For tests, the UI
 * screenshots and trying campaigns locally (`npm run mail:sink`) without a
 * real mail account. Speaks just enough SMTP for nodemailer: EHLO, AUTH
 * PLAIN/LOGIN, MAIL, RCPT, DATA, RSET, NOOP, QUIT. No TLS: loopback only.
 */
import { createServer, type Server, type Socket } from "node:net";
import type { AddressInfo } from "node:net";

export interface SinkMessage {
  from: string;
  to: string[];
  /** Header names lower-cased; folded lines joined. */
  headers: Record<string, string>;
  raw: string;
}

export interface SinkOptions {
  /** Accepted logins; when set, any other user/password gets 535. */
  users?: Record<string, string>;
  /** Reply for a recipient, e.g. 451 (try later) or 550 (no such user); undefined = accept. */
  rcptReply?: (address: string) => { code: number; message?: string } | undefined;
}

export class SmtpSink {
  readonly messages: SinkMessage[] = [];
  private server: Server;
  private sockets = new Set<Socket>();

  constructor(private opts: SinkOptions = {}) {
    this.server = createServer((s) => this.session(s));
  }

  async listen(port = 0, host = "127.0.0.1"): Promise<number> {
    await new Promise<void>((ok) => this.server.listen(port, host, ok));
    return (this.server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((ok) => this.server.close(() => ok()));
  }

  private session(sock: Socket): void {
    this.sockets.add(sock);
    sock.on("close", () => this.sockets.delete(sock));
    sock.on("error", () => {});
    sock.setEncoding("utf8");
    const say = (line: string) => sock.write(`${line}\r\n`);
    let buf = "";
    let mode: "cmd" | "data" | "auth-plain" | "auth-user" | "auth-pass" = "cmd";
    let authUser = "";
    let authed = !this.opts.users;
    let from = "";
    let to: string[] = [];
    let data: string[] = [];

    const login = (user: string, pass: string) => {
      authed = !this.opts.users || this.opts.users[user] === pass;
      say(authed ? "235 2.7.0 Authentication successful" : "535 5.7.8 Username and Password not accepted");
    };
    const b64 = (s: string) => Buffer.from(s, "base64").toString("utf8");
    const plain = (arg: string) => {
      const [, user = "", pass = ""] = b64(arg).split("\0");
      login(user, pass);
    };

    const line = (l: string) => {
      if (mode === "data") {
        if (l === ".") {
          mode = "cmd";
          this.messages.push(parse(from, to, data.join("\r\n")));
          say(`250 2.0.0 OK queued as sink-${this.messages.length}`);
          from = "";
          to = [];
          data = [];
        } else data.push(l.startsWith("..") ? l.slice(1) : l);
        return;
      }
      if (mode === "auth-plain") return ((mode = "cmd"), plain(l));
      if (mode === "auth-user") return ((authUser = b64(l)), (mode = "auth-pass"), say("334 UGFzc3dvcmQ6"));
      if (mode === "auth-pass") return ((mode = "cmd"), login(authUser, b64(l)));

      const [verb = "", ...rest] = l.split(" ");
      const arg = rest.join(" ");
      switch (verb.toUpperCase()) {
        case "EHLO":
          return sock.write("250-wexmira-sink\r\n250-AUTH PLAIN LOGIN\r\n250-8BITMIME\r\n250 SMTPUTF8\r\n");
        case "HELO":
          return say("250 wexmira-sink");
        case "AUTH": {
          const [method = "", initial] = arg.split(" ");
          if (method.toUpperCase() === "PLAIN") return initial ? plain(initial) : ((mode = "auth-plain"), say("334 "));
          if (method.toUpperCase() === "LOGIN") return initial ? ((authUser = b64(initial)), (mode = "auth-pass"), say("334 UGFzc3dvcmQ6")) : ((mode = "auth-user"), say("334 VXNlcm5hbWU6"));
          return say("504 5.5.4 Unrecognized authentication type");
        }
        case "MAIL":
          if (!authed) return say("530 5.7.0 Authentication required");
          from = addr(arg);
          return say("250 2.1.0 OK");
        case "RCPT": {
          const a = addr(arg);
          const r = this.opts.rcptReply?.(a);
          if (r) return say(`${r.code} ${r.message ?? (r.code >= 500 ? "5.1.1 No such user" : "4.2.1 Try again later")}`);
          to.push(a);
          return say("250 2.1.5 OK");
        }
        case "DATA":
          if (!to.length) return say("554 5.5.1 No valid recipients");
          mode = "data";
          return say("354 Go ahead");
        case "RSET":
          from = "";
          to = [];
          return say("250 2.0.0 OK");
        case "NOOP":
          return say("250 2.0.0 OK");
        case "QUIT":
          say("221 2.0.0 Bye");
          return void sock.end();
        default:
          return say("502 5.5.2 Command not recognized");
      }
    };

    sock.on("data", (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const l = buf.slice(0, i);
        buf = buf.slice(i + 2);
        line(l);
      }
    });
    say("220 wexmira-sink ESMTP");
  }
}

const addr = (arg: string) => /<([^>]*)>/.exec(arg)?.[1] ?? arg.replace(/^(FROM|TO):/i, "").trim();

function parse(from: string, to: string[], raw: string): SinkMessage {
  const head = raw.split("\r\n\r\n")[0] ?? "";
  const headers: Record<string, string> = {};
  let last = "";
  for (const l of head.split("\r\n")) {
    if (/^\s/.test(l) && last) headers[last] += ` ${l.trim()}`;
    else {
      const i = l.indexOf(":");
      if (i <= 0) continue;
      last = l.slice(0, i).toLowerCase();
      headers[last] = l.slice(i + 1).trim();
    }
  }
  return { from, to, headers, raw };
}
