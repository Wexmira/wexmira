/**
 * Encrypts mail credentials (SMTP passwords, API keys, OAuth refresh tokens)
 * at rest with AES-256-GCM. The key comes from WEXMIRA_SECRET; losing
 * it means re-entering the mail settings, never losing survey data.
 */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

export class Secrets {
  private key: Buffer;

  constructor(secret: string) {
    if (secret.length < 16) throw new Error("WEXMIRA_SECRET must be at least 16 characters");
    this.key = scryptSync(secret, "wexmira-secrets-v1", 32);
  }

  encrypt(value: unknown): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
  }

  decrypt<T = unknown>(blob: string): T {
    const [v, iv, tag, data] = blob.split(".");
    if (v !== "v1" || !iv || !tag || !data) throw new Error("Unknown secret format");
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    const plain = Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]);
    return JSON.parse(plain.toString("utf8")) as T;
  }
}
