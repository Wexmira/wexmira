#!/usr/bin/env node
/**
 * Rotate WEXMIRA_SECRET: re-encrypt everything encrypted with the old key under a new one, in one transaction:
 * mail account credentials, secret settings, encrypted answers (privacy.encryptAnswers) and two-factor secrets.
 *
 *   WEXMIRA_SECRET=<old> WEXMIRA_NEW_SECRET=<new> npm run secrets:rotate
 *
 * Stop the server and MCP clients first, back up the database, then start them again with the new secret.
 * Encrypted backup files keep the old key: keep the old secret until they have rotated out
 * (privacy.backupRetentionDays), or restore them with the old secret and back up again.
 */
import { dbConfigFromEnv, describeDb, Secrets, Store } from "@wexmira/db";

const oldKey = process.env.WEXMIRA_SECRET;
const newKey = process.env.WEXMIRA_NEW_SECRET;
if (!oldKey || !newKey) {
  console.error("Set WEXMIRA_SECRET (the current key) and WEXMIRA_NEW_SECRET (16+ characters).");
  process.exit(2);
}
if (oldKey === newKey) {
  console.error("The new secret is the same as the old one.");
  process.exit(2);
}
const from = new Secrets(oldKey);
const to = new Secrets(newKey);
const config = dbConfigFromEnv(process.env);
const store = await Store.open(config, from);
const counts = { mailAccounts: 0, settings: 0, responses: 0, twoFactor: 0 };
try {
  await store.tx(async (q) => {
    for (const r of await q.selectFrom("mail_accounts").select(["id", "config_enc"]).execute()) {
      await q.updateTable("mail_accounts").set({ config_enc: to.encrypt(from.decrypt(String(r.config_enc))) }).where("id", "=", r.id).execute();
      counts.mailAccounts++;
    }
    for (const r of await q.selectFrom("settings").select(["setting_key", "value_json"]).execute()) {
      const v = JSON.parse(String(r.value_json));
      if (!v || typeof v !== "object" || typeof v.enc !== "string") continue;
      await q.updateTable("settings").set({ value_json: JSON.stringify({ enc: to.encrypt(from.decrypt(v.enc)) }) }).where("setting_key", "=", r.setting_key).execute();
      counts.settings++;
    }
    for (const r of await q.selectFrom("responses").select(["id", "sealed_json"]).where("sealed_json", "is not", null).execute()) {
      await q.updateTable("responses").set({ sealed_json: to.encrypt(from.decrypt(String(r.sealed_json))) }).where("id", "=", r.id).execute();
      counts.responses++;
    }
    for (const r of await q.selectFrom("users").select(["id", "totp_secret_enc"]).where("totp_secret_enc", "like", "enc:%").execute()) {
      await q.updateTable("users").set({ totp_secret_enc: `enc:${to.encrypt(from.decrypt(String(r.totp_secret_enc).slice(4)))}` }).where("id", "=", r.id).execute();
      counts.twoFactor++;
    }
    await store.audit("system", "rotate_secret", undefined, counts, q);
  });
  console.log(`Re-encrypted in ${describeDb(config)}:`, counts);
  console.log("Now set WEXMIRA_SECRET to the new value everywhere (server, MCP clients) and restart.");
} finally {
  await store.close();
}
