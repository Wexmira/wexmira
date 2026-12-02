/**
 * Two-factor sign-in with an authenticator app (TOTP, RFC 6238: 6 digits, 30-second steps, SHA-1, the format
 * every authenticator app reads) and one-time recovery codes. The secret is kept encrypted with WEXMIRA_SECRET
 * when it is set; recovery codes are kept as SHA-256 hashes only.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { StoreError, type Store, type UserRow } from "./store.js";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const c of clean) {
    value = (value << 5) | B32.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** The code for a time (ms). */
export function totpCode(secret: string, at = Date.now(), step = 30): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / step)));
  const h = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1]! & 15;
  const n = ((h[o]! & 127) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(n % 1_000_000).padStart(6, "0");
}

/** Accepts the current code and one step either side (clock drift). */
export function verifyTotp(secret: string, code: string, at = Date.now()): boolean {
  const c = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return false;
  return [-1, 0, 1].some((w) => {
    const want = Buffer.from(totpCode(secret, at + w * 30_000));
    return timingSafeEqual(want, Buffer.from(c));
  });
}

export const otpauthUri = (secret: string, account: string, issuer = "Wexmira") =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

const hashCode = (c: string) => createHash("sha256").update(c.replace(/[\s-]/g, "").toLowerCase()).digest("hex");

function sealSecret(store: Store, secret: string): string {
  return store.secrets ? `enc:${store.secrets.encrypt(secret)}` : `plain:${secret}`;
}
function openSecret(store: Store, stored: string): string {
  if (stored.startsWith("enc:")) {
    if (!store.secrets) throw new StoreError("Two-factor secrets are encrypted: start the server with the same WEXMIRA_SECRET");
    return store.secrets.decrypt<string>(stored.slice(4));
  }
  return stored.replace(/^plain:/, "");
}

/** Start enrolment: a new secret (stored, not yet active) and the otpauth:// link for the authenticator app. */
export async function beginTotp(store: Store, user: UserRow): Promise<{ secret: string; uri: string }> {
  const secret = base32Encode(randomBytes(20));
  await store.db.updateTable("users").set({ totp_secret_enc: sealSecret(store, secret), totp_enabled: 0 }).where("id", "=", user.id).execute();
  const issuer = (await store.setting<string>("general.name")) || "Wexmira";
  return { secret, uri: otpauthUri(secret, user.email, issuer) };
}

/** Finish enrolment with a code from the app; returns ten one-time recovery codes (shown once). */
export async function confirmTotp(store: Store, userId: string, code: string): Promise<{ recoveryCodes: string[] }> {
  const r = await store.db.selectFrom("users").select(["totp_secret_enc", "email"]).where("id", "=", userId).executeTakeFirst();
  if (!r?.totp_secret_enc) throw new StoreError("Start two-factor setup first", "conflict");
  if (!verifyTotp(openSecret(store, String(r.totp_secret_enc)), code)) throw new StoreError("That code is not right; check the time on your phone and try the next one", "invalid");
  const codes = Array.from({ length: 10 }, () => randomBytes(5).toString("hex").replace(/(.{5})/, "$1-"));
  await store.db.updateTable("users").set({ totp_enabled: 1, recovery_json: JSON.stringify(codes.map(hashCode)) }).where("id", "=", userId).execute();
  await store.audit(`web:${r.email}`, "enable_2fa", userId);
  return { recoveryCodes: codes };
}

/** Check a sign-in's second step: an app code, or a recovery code (used up). */
export async function checkSecondFactor(store: Store, userId: string, code: string): Promise<boolean> {
  const r = await store.db.selectFrom("users").select(["totp_secret_enc", "totp_enabled", "recovery_json"]).where("id", "=", userId).executeTakeFirst();
  if (!r?.totp_secret_enc || Number(r.totp_enabled) !== 1) return false;
  if (verifyTotp(openSecret(store, String(r.totp_secret_enc)), code)) return true;
  const codes = JSON.parse(String(r.recovery_json ?? "[]")) as string[];
  const h = hashCode(code);
  if (!codes.includes(h)) return false;
  await store.db.updateTable("users").set({ recovery_json: JSON.stringify(codes.filter((c) => c !== h)) }).where("id", "=", userId).execute();
  return true;
}

export async function disableTotp(store: Store, userId: string, actor = "system"): Promise<void> {
  await store.db.updateTable("users").set({ totp_enabled: 0, totp_secret_enc: null, recovery_json: null }).where("id", "=", userId).execute();
  await store.audit(actor, "disable_2fa", userId);
}
