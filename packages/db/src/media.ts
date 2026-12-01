/**
 * Pictures for the media library: what a file really is (from its first
 * bytes, never from its name or a Content-Type header), its size in pixels,
 * and whether an SVG is safe to show. Only PNG, JPEG, GIF, WebP, AVIF and
 * SVG are accepted.
 */

export const IMAGE_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
} as const;
export type ImageMime = keyof typeof IMAGE_TYPES;

/** Larger pictures (in pixels per side) are refused: decompression bombs. */
export const MAX_IMAGE_SIDE = 12_000;

export interface ImageInfo {
  mime: ImageMime;
  ext: string;
  width: number | null;
  height: number | null;
}

export class ImageError extends Error {}

/** Check a picture's bytes. Throws ImageError with a fix-it message when it isn't a supported, safe picture. */
export function inspectImage(buf: Buffer): ImageInfo {
  if (buf.length < 12) throw new ImageError("The file is empty or too small to be a picture.");
  let info: ImageInfo | null;
  try {
    info = sniff(buf);
  } catch (e) {
    if (e instanceof RangeError) throw new ImageError("The picture is cut off or damaged (its header is incomplete).");
    throw e;
  }
  if (!info) throw new ImageError("Not a supported picture: use PNG, JPEG, GIF, WebP, AVIF or SVG.");
  if (info.width === 0 || info.height === 0) throw new ImageError(`The picture is ${info.width}x${info.height} px: an empty picture can't be shown.`);
  if ((info.width ?? 0) > MAX_IMAGE_SIDE || (info.height ?? 0) > MAX_IMAGE_SIDE) throw new ImageError(`The picture is ${info.width}x${info.height} px; the largest side may be ${MAX_IMAGE_SIDE} px.`);
  if (info.mime === "image/svg+xml") {
    const problems = svgProblems(buf.toString("utf8"));
    if (problems.length) throw new ImageError(`This SVG is not safe to show: ${problems.join("; ")}.`);
  }
  return info;
}

function sniff(b: Buffer): ImageInfo | null {
  const at = (s: string, o = 0) => b.subarray(o, o + s.length).toString("latin1") === s;
  if (b[0] === 0x89 && at("PNG", 1)) {
    if (b.length < 24 || !at("IHDR", 12)) throw new ImageError("The PNG is cut off or damaged (no IHDR header).");
    return { mime: "image/png", ext: "png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (at("GIF87a") || at("GIF89a")) return { mime: "image/gif", ext: "gif", width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: "jpg", ...jpegSize(b) };
  if (at("RIFF") && at("WEBP", 8)) return { mime: "image/webp", ext: "webp", ...webpSize(b) };
  if (at("ftyp", 4) && (at("avif", 8) || at("avis", 8))) return { mime: "image/avif", ext: "avif", width: null, height: null };
  const head = b.subarray(0, 1024).toString("utf8").replace(/^﻿/, "").trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) return { mime: "image/svg+xml", ext: "svg", ...svgSize(b.toString("utf8")) };
  return null;
}

function jpegSize(b: Buffer): { width: number | null; height: number | null } {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return { width: null, height: null };
    const marker = b[i + 1]!;
    const len = b.readUInt16BE(i + 2);
    // SOF0-SOF15 except DHT (c4), JPG (c8) and DAC (cc) carry the frame size.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return { width: null, height: null };
}

function webpSize(b: Buffer): { width: number | null; height: number | null } {
  const chunk = b.subarray(12, 16).toString("latin1");
  if (chunk === "VP8X" && b.length >= 30) return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  if (chunk === "VP8L" && b.length >= 25) {
    const bits = b.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  if (chunk === "VP8 " && b.length >= 30) return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  return { width: null, height: null };
}

function svgSize(text: string): { width: number | null; height: number | null } {
  const tag = /<svg[^>]*>/i.exec(text)?.[0] ?? "";
  const num = (name: string) => {
    const m = new RegExp(`\\s${name}\\s*=\\s*["']\\s*([0-9.]+)(px)?\\s*["']`, "i").exec(tag);
    return m ? Math.round(Number(m[1])) : null;
  };
  let width = num("width");
  let height = num("height");
  const vb = /viewBox\s*=\s*["']\s*[-0-9.]+[\s,]+[-0-9.]+[\s,]+([0-9.]+)[\s,]+([0-9.]+)/i.exec(tag);
  if (vb && (width === null || height === null)) {
    width ??= Math.round(Number(vb[1]));
    height ??= Math.round(Number(vb[2]));
  }
  return { width, height };
}

/**
 * Reasons an SVG is unsafe: scripts, event handlers, links to other
 * documents, embedded HTML, entities (billion laughs). Pictures are also
 * served with a sandboxing Content-Security-Policy, so this is the second lock.
 */
export function svgProblems(text: string): string[] {
  const out: string[] = [];
  // Element names may carry a namespace prefix (<x:script>); attributes may follow a "/" or a quote, not only a space.
  if (/<([\w.-]+:)?script[\s>/]/i.test(text)) out.push("it contains a script");
  if (/[\s/"']on[a-z]+\s*=/i.test(text)) out.push("it has event handlers (on...=)");
  if (/<!ENTITY/i.test(text)) out.push("it declares entities");
  if (/<([\w.-]+:)?(foreignObject|iframe|embed|object)[\s>/]/i.test(text)) out.push("it embeds other content (foreignObject, iframe, embed, object)");
  if (/(java|vb)script\s*:/i.test(text)) out.push("it has a javascript: link");
  for (const m of text.matchAll(/(?:xlink:)?href\s*=\s*["']\s*([^"']*)["']/gi)) {
    const v = m[1]!;
    if (!v.startsWith("#") && !/^data:image\/(png|jpeg|gif|webp);/i.test(v)) {
      out.push("it links to other files (href)");
      break;
    }
  }
  if (/@import|url\(\s*["']?\s*(https?:|\/\/)/i.test(text)) out.push("its styles load other files");
  return out;
}

/** "data:image/png;base64,...." or plain base64 -> bytes (null when it isn't valid base64). */
export function decodeBase64(input: string): Buffer | null {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(input.trim());
  if (m && !m[2]) return Buffer.from(decodeURIComponent(m[3]!), "utf8");
  const body = (m ? m[3]! : input).replace(/\s+/g, "");
  if (!body || !/^[A-Za-z0-9+/_-]*={0,2}$/.test(body)) return null;
  return Buffer.from(body, "base64");
}

/** A tidy file name for a picture: the given name's base (letters and digits of any script, - _ .) with the real extension. */
export function mediaFileName(name: string | undefined, ext: string): string {
  const baseName = (name ?? "")
    .split(/[\\/]/)
    .pop()!
    .replace(/\.[A-Za-z0-9]{1,5}$/, "")
    // Letters and digits of any script stay (ලාංකික photo.png); the URL percent-encodes them.
    .normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 80);
  return `${baseName || "picture"}.${ext}`;
}
