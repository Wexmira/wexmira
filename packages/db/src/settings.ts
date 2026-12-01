/**
 * Instance settings for the admin dashboard. Each setting has a default, an
 * optional environment variable that overrides it (and makes it read-only in
 * the UI), and is stored in the `settings` table when an admin changes it.
 * Secret settings are encrypted with WEXMIRA_SECRET and never read back:
 * the UI and the tools only see whether one is set.
 *
 * Database connection settings are not here: the server needs them before it
 * can read this table, so they come from WEXMIRA_DB_URL / .env (see the
 * Database page and docs/DATABASES.md).
 */

export type SettingGroup = "general" | "email" | "security" | "storage" | "exports" | "themes" | "localisation";
export const SETTING_GROUPS: SettingGroup[] = ["general", "email", "security", "storage", "exports", "themes", "localisation"];

export interface SettingDef {
  key: string;
  group: SettingGroup;
  label: string;
  type: "string" | "text" | "number" | "boolean" | "select" | "list" | "color" | "url" | "email";
  default: unknown;
  help?: string;
  /** Environment variable that overrides the stored value. */
  env?: string;
  secret?: boolean;
  options?: string[];
  min?: number;
  max?: number;
  /** Text settings that can't be empty (set null to go back to the default). */
  required?: boolean;
  /** Shown to every signed-in user (instance name, branding, export defaults); the rest is admin only. */
  public?: boolean;
}

const tz = (() => {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return ["UTC"];
  }
})();

export const SETTINGS: SettingDef[] = [
  // General
  { key: "general.name", group: "general", label: "Instance name", type: "string", default: "Wexmira", help: "Shown in the top bar and in emails.", public: true, max: 80, required: true },
  { key: "general.baseUrl", group: "general", label: "Base URL", type: "url", default: "", env: "WEXMIRA_BASE_URL", help: "Public address respondents use, for survey and unsubscribe links. Read when the server starts." },
  { key: "general.language", group: "general", label: "Default language", type: "string", default: "en", help: "Language code (en, si, ta, ...) for new surveys.", public: true, max: 35 },
  { key: "general.timezone", group: "general", label: "Time zone", type: "select", default: "UTC", options: ["UTC", ...tz.filter((z) => z !== "UTC")], help: "Default time zone of new surveys (close dates, today() and age())." },
  { key: "general.brandColor", group: "general", label: "Brand colour", type: "color", default: "#4c4fd9", public: true, help: "Buttons, links and the active tab in the web app." },
  { key: "general.logoUrl", group: "general", label: "Logo URL", type: "url", default: "", public: true, help: "Shown in the top bar instead of the Wexmira mark." },
  { key: "general.supportEmail", group: "general", label: "Support email", type: "email", default: "", public: true, help: "Shown to signed-in users who need help." },

  // Email (sending accounts with their SMTP or Gmail login live under Email > Mail accounts)
  { key: "email.queuePaused", group: "email", label: "Pause all sending", type: "boolean", default: false, help: "The worker sends nothing while this is on; emails wait in the queue." },
  { key: "email.maxAttempts", group: "email", label: "Attempts before an email fails", type: "number", default: 5, min: 1, max: 20, help: "Retries wait 1, 4, 16, 64 ... minutes." },
  { key: "email.defaultRatePerMinute", group: "email", label: "Default emails per minute", type: "number", default: 20, min: 1, max: 10000, help: "For new mail accounts." },
  { key: "email.defaultDailyLimit", group: "email", label: "Default daily limit", type: "number", default: 0, min: 0, max: 10000000, help: "For new mail accounts; 0 = no limit (Gmail allows about 500 a day)." },
  { key: "email.defaultFromName", group: "email", label: "Default from name", type: "string", default: "", max: 120, help: "For new mail accounts." },
  { key: "email.defaultReplyTo", group: "email", label: "Default reply-to", type: "email", default: "", help: "For new mail accounts." },
  { key: "email.suppressHardBounces", group: "email", label: "Stop emailing hard bounces", type: "boolean", default: true, help: "A permanent 550 error puts the address on the suppression list." },
  { key: "email.listUnsubscribe", group: "email", label: "One-click unsubscribe headers", type: "boolean", default: true, help: "List-Unsubscribe and RFC 8058 one-click headers (Gmail and Yahoo require them for bulk mail)." },
  { key: "email.bounceWebhookSecret", group: "email", label: "Bounce webhook secret", type: "string", default: "", secret: true, help: "Your provider can POST {\"email\":\"...\",\"type\":\"bounce\"|\"complaint\"} to /api/hooks/bounce?secret=<this>." },

  // Security
  { key: "security.passwordMinLength", group: "security", label: "Minimum password length", type: "number", default: 8, min: 8, max: 128 },
  { key: "security.passwordRequireMixed", group: "security", label: "Passwords need letters and digits", type: "boolean", default: false },
  { key: "security.sessionHours", group: "security", label: "Session lifetime (hours)", type: "number", default: 168, min: 1, max: 8760, help: "New sign-ins; existing sessions keep their end time." },
  { key: "security.maxFailedLogins", group: "security", label: "Failed sign-ins before a 15-minute lock", type: "number", default: 10, min: 3, max: 100, help: "Per account and address." },

  // Storage and uploads
  { key: "storage.uploadDir", group: "storage", label: "Upload folder", type: "string", default: "uploads", env: "WEXMIRA_UPLOAD_DIR", help: "Where respondents' files (file_upload questions) are kept." },
  { key: "storage.maxUploadMb", group: "storage", label: "Largest upload (MB)", type: "number", default: 10, min: 1, max: 1024 },
  { key: "storage.maxImageMb", group: "storage", label: "Largest picture (MB)", type: "number", default: 5, min: 1, max: 25, help: "Pictures in the media library (logos, backgrounds, question and answer pictures). They are kept in the database." },
  { key: "storage.imageFetchPrivate", group: "storage", label: "Let upload_image fetch from private network addresses", type: "boolean", default: false, help: "Off: picture URLs that point at this server's own network (localhost, 10.x, 192.168.x...) are refused, so agents can't reach internal services." },
  { key: "storage.allowedTypes", group: "storage", label: "Allowed file types", type: "list", default: ["pdf", "png", "jpg", "jpeg", "gif", "webp", "docx", "xlsx", "csv", "txt"], help: "File extensions, comma separated." },

  // Exports
  { key: "exports.dir", group: "exports", label: "Export folder (MCP)", type: "string", default: "exports", env: "WEXMIRA_EXPORT_DIR", help: "Where export_responses and export_pdf write files." },
  { key: "exports.defaultFormat", group: "exports", label: "Default format", type: "select", default: "csv", options: ["csv", "xlsx", "sav"], public: true },
  { key: "exports.labels", group: "exports", label: "Option labels instead of codes", type: "boolean", default: false, public: true },
  { key: "exports.includeMeta", group: "exports", label: "Include response id, status and times", type: "boolean", default: true, public: true },

  // Themes
  { key: "themes.defaultPreset", group: "themes", label: "Theme of new surveys", type: "select", default: "", options: ["", "light", "dark", "minimal"], help: "Empty = no theme (the respondent page's default look)." },
  { key: "themes.defaultPrimaryColor", group: "themes", label: "Primary colour of new surveys", type: "color", default: "" },
  { key: "themes.hideBranding", group: "themes", label: "Hide 'Made with Wexmira' on new surveys", type: "boolean", default: false },

  // Localisation
  { key: "localisation.languages", group: "localisation", label: "Languages offered", type: "list", default: ["en", "si", "ta"], public: true, help: "Language codes suggested when adding a translation." },
  { key: "localisation.dateFormat", group: "localisation", label: "Date format", type: "select", default: "locale", options: ["locale", "iso", "dmy", "mdy"], public: true, help: "How dates appear in the web app: the browser's own style, 2026-12-01, 01/12/2026 or 12/01/2026." },
];

export const SETTING_BY_KEY = new Map(SETTINGS.map((s) => [s.key, s]));

const HEX = /^#[0-9a-f]{6}$/i;

/** Check and normalise one value; returns an error message or the clean value. */
export function checkSetting(def: SettingDef, v: unknown): { value: unknown } | { error: string } {
  const bad = (m: string) => ({ error: `${def.key}: ${m}` });
  switch (def.type) {
    case "boolean":
      return typeof v === "boolean" ? { value: v } : bad("must be true or false");
    case "number": {
      if (typeof v !== "number" || !Number.isFinite(v)) return bad("must be a number");
      if (!Number.isInteger(v)) return bad("must be a whole number");
      if (def.min !== undefined && v < def.min) return bad(`must be at least ${def.min}`);
      if (def.max !== undefined && v > def.max) return bad(`must be at most ${def.max}`);
      return { value: v };
    }
    case "list": {
      const list = typeof v === "string" ? v.split(",") : v;
      if (!Array.isArray(list) || list.some((x) => typeof x !== "string")) return bad("must be a list of words");
      const clean = [...new Set(list.map((x: string) => x.trim()).filter(Boolean))];
      if (clean.length > 100 || clean.some((x) => x.length > 40)) return bad("too many or too long entries");
      return { value: clean };
    }
    default: {
      if (typeof v !== "string") return bad("must be text");
      const s = v.trim();
      // Control characters (NUL, escapes) are never wanted; text settings may keep line breaks and tabs.
      if (def.type === "text" ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s) : /[\u0000-\u001f\u007f]/.test(s)) return bad("can't contain control characters");
      if (def.required && !s) return bad("can't be empty");
      if (s.length >(def.max ?? (def.type === "text" ? 5000 : 500))) return bad(`can have at most ${def.max ?? 500} characters`);
      if (def.type === "select" && !def.options!.includes(s)) return bad(`must be one of ${def.options!.slice(0, 8).map((o) => o || "(empty)").join(", ")}${def.options!.length > 8 ? ", ..." : ""}`);
      if (def.type === "color" && s && !HEX.test(s)) return bad("must be a colour like #2f6fed");
      if (def.type === "url" && s && !/^https?:\/\/[^\s]+$/i.test(s)) return bad("must be an http(s) URL");
      if (def.type === "email" && s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return bad("must be an email address");
      if (def.key === "general.language" && s && !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(s)) return bad("must be a language code such as en or si");
      return { value: s };
    }
  }
}

/** Environment values are text: turn them into the setting's type. */
export function fromEnv(def: SettingDef, raw: string): unknown {
  if (def.type === "boolean") return raw === "1" || raw.toLowerCase() === "true";
  if (def.type === "number") return Number(raw);
  if (def.type === "list") return raw.split(",").map((x) => x.trim()).filter(Boolean);
  return raw;
}

/** The environment variable for a setting: its own (e.g. WEXMIRA_BASE_URL) or WEXMIRA_SETTING_<GROUP>_<NAME>. */
export const envName = (def: SettingDef) => def.env ?? `WEXMIRA_SETTING_${def.key.replace(/\./g, "_").replace(/([a-z])([A-Z])/g, "$1_$2").toUpperCase()}`;

export interface SettingView {
  key: string;
  group: SettingGroup;
  label: string;
  type: SettingDef["type"];
  help?: string;
  options?: string[];
  min?: number;
  max?: number;
  secret: boolean;
  /** The value in use; for secrets "••••••" when set, else "". */
  value: unknown;
  default: unknown;
  /** Where the value comes from. env = read-only here. */
  source: "default" | "database" | "env";
  env: string;
  /** Secrets: whether a value is set. */
  isSet?: boolean;
  updatedAt?: string | null;
  updatedBy?: string | null;
}
