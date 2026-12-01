/**
 * Download a picture for upload_image from an http(s) URL, safely:
 * - only http and https, at most 3 redirects (each one checked again);
 * - the address is checked when the connection is made (not only when the
 *   name is first looked up), so a name can't switch to a private address
 *   in between: loopback, private, link-local, CGNAT, multicast and other
 *   internal addresses are refused unless storage.imageFetchPrivate is on;
 * - a size cap while reading (the Content-Length header is not trusted)
 *   and a 15 s timeout.
 * What the bytes are is decided afterwards by inspectImage, not by the
 * server's Content-Type.
 */
import { lookup } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const)
  PRIVATE.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
  ["64:ff9b::", 96],
] as const)
  PRIVATE.addSubnet(net, bits, "ipv6");

export function isPrivateAddress(address: string): boolean {
  const v4mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (v4mapped) return PRIVATE.check(v4mapped[1]!, "ipv4");
  const family = isIP(address);
  if (!family) return true;
  return PRIVATE.check(address, family === 4 ? "ipv4" : "ipv6");
}

export class FetchImageError extends Error {}

export interface FetchedImage {
  data: Buffer;
  finalUrl: string;
  /** File name from the URL path (the real type is checked later). */
  name: string;
}

export async function fetchImage(url: string, opts: { maxBytes: number; allowPrivate?: boolean; timeoutMs?: number }): Promise<FetchedImage> {
  let current = url;
  for (let hop = 0; hop <= 3; hop++) {
    let u: URL;
    try {
      u = new URL(current);
    } catch {
      throw new FetchImageError(`Not a valid URL: ${current.slice(0, 200)}`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new FetchImageError("Only http and https picture URLs can be fetched.");
    if (u.username || u.password) throw new FetchImageError("URLs with a user name or password are not fetched.");
    const res = await get(u, opts);
    if (res.status >= 300 && res.status < 400 && res.location) {
      current = new URL(res.location, u).toString();
      continue;
    }
    if (res.status !== 200) throw new FetchImageError(`The server answered HTTP ${res.status} for ${u.toString().slice(0, 200)}.`);
    const name = decodeURIComponent(u.pathname.split("/").pop() || "picture").slice(0, 120);
    return { data: res.body!, finalUrl: u.toString(), name };
  }
  throw new FetchImageError("Too many redirects (more than 3).");
}

function get(u: URL, opts: { maxBytes: number; allowPrivate?: boolean; timeoutMs?: number }): Promise<{ status: number; location?: string; body?: Buffer }> {
  // Every address the name resolves to is checked at connect time (DNS rebinding can't slip through).
  const guarded: LookupFunction = (hostname, options, cb) => {
    lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return cb(err, "", 4);
      const list = addresses as unknown as { address: string; family: number }[];
      const bad = list.find((a) => !opts.allowPrivate && isPrivateAddress(a.address));
      if (bad) return cb(new FetchImageError(`${hostname} points at a private or local address (${bad.address}); such URLs are refused (Admin > Settings > Storage can allow them).`), "", 4);
      if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, a: typeof list) => void)(null, list);
      cb(null, list[0]!.address, list[0]!.family);
    });
  };
  const literal = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(literal) && !opts.allowPrivate && isPrivateAddress(literal)) return Promise.reject(new FetchImageError(`${literal} is a private or local address; such URLs are refused (Admin > Settings > Storage can allow them).`));

  return new Promise((resolve, reject) => {
    const req = (u.protocol === "https:" ? httpsRequest : httpRequest)(u, { method: "GET", lookup: guarded, headers: { "user-agent": "Wexmira/upload_image", accept: "image/*" }, timeout: opts.timeoutMs ?? 15_000 }, (res: IncomingMessage) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve({ status, ...(res.headers.location ? { location: res.headers.location } : {}) });
      }
      if (status !== 200) {
        res.resume();
        return resolve({ status });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > opts.maxBytes) {
          req.destroy(new FetchImageError(`The picture is larger than ${(opts.maxBytes / 1024 / 1024).toFixed(0)} MB (Admin > Settings > Storage).`));
          return;
        }
        chunks.push(c);
      });
      res.on("end", () => resolve({ status, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new FetchImageError("The picture took too long to download (15 s).")));
    req.on("error", (e) => reject(e instanceof FetchImageError ? e : new FetchImageError(`Could not fetch the picture: ${e.message}`)));
    req.end();
  });
}
