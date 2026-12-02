/**
 * The Wexmira MCP server. Works with any MCP client: Claude Code,
 * Google Antigravity, OpenAI Codex CLI, Gemini CLI, Cursor... over stdio.
 */
import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { StoreError } from "@wexmira/db";
import { personalMode, ToolError, type Ctx } from "./context.js";
import { jsonSchemaFor, type ToolDef } from "./registry.js";
import { collectTools } from "./tools/collect.js";
import { analyticsTools } from "./tools/analytics.js";
import { dataTools } from "./tools/data.js";
import { pdfTools } from "./tools/pdf.js";
import { designTools } from "./tools/design.js";
import { logicTools } from "./tools/logic.js";
import { mailTools } from "./tools/mail.js";
import { adminTools } from "./tools/admin.js";
import { versionTools } from "./tools/versions.js";
import { lookTools } from "./tools/look.js";
import { layoutTools } from "./tools/layout.js";
import { privacyTools } from "./tools/privacy.js";

export const INSTRUCTIONS = `Wexmira: design, run and analyse surveys.
Workflow: create_survey -> add pages/questions -> set_welcome_page, set_ending (complete, screenout, quota_full) -> add_logic_rule / set_display_condition for skip logic and branching -> set_quota -> simulate_response for every path -> publish_survey (a new immutable version; the draft stays editable) -> get_share_links (public link, embed) or set_collection_settings (close date, limit, identification) -> import_contacts, add_mail_account, create_campaign, preview_campaign_email, send_campaign (confirm with the user first), or create_personal_links for SMS/chat -> response_summary, export_responses (csv, xlsx, sav).
Existing SurveyJS surveys: import_surveyjs_json. Panels group questions (add_question with a panel id); dynamic_panel repeats a template per entry. Calculated values, custom conditions and validators use expressions (get_survey_format part 'expressions'). Quizzes: correctAnswer on questions. Translations: get_translations / set_translation.
Drafts and versions: edits change the draft only; respondents get the live version until you publish again. compare_versions shows what changed, list_versions the history, restore_version rolls the live version back (or copies a version into the draft), unpublish_survey takes it offline, save_draft marks a checkpoint. Admin: get_settings / update_settings, system_health, admin_overview, list_audit_log.
Look and design: upload_image (local path, url or base64) -> its /media/... url goes into update_survey_theme (colours, dark mode, fonts, buttons, progress bar, logo, header, footer), set_background, design_welcome_page, design_end_page (thank-you, screenout, quota-full; blocks, buttons, redirect countdown), design_closed_page, set_question_image, set_option_image; apply_theme / create_theme / list_themes and save_design_template / apply_design_template reuse looks; set_custom_css is sandboxed. Check your design with preview_survey_screenshot (a PNG of any screen, desktop or mobile, light or dark).
Dashboards: save_dashboard (filters, statuses) -> lay it out like the web editor: get_dashboard_layout (text grid + definition), add_widget (chart, nps, kpi, table, crosstab, nps_segment, text, image), add_container (section, card, row, column, tabs; nestable, title, background, padding, collapsible), set_widget_size (columns x rows, fullWidth), move_widget (x/y, into a container, order, tablet/phone places), update_layout_item, duplicate_layout_item, remove_layout_item, set_layout_options (columns, row height, full/fixed width, compact). Check it with preview_dashboard_screenshot (desktop, tablet, phone); export_dashboard_pdf; share_dashboard gives a read-only link.
Privacy (GDPR): set_privacy_notice, set_consent_items, set_privacy_collection, set_data_class and privacy_check before publishing surveys that collect personal data (publishing is refused while the check has errors); set_retention_policy, data_inventory, generate_dpia_draft. Requests from people: create_subject_request -> find_subject_data -> export_subject_data / rectify_response / restrict_subject / record_objection / withdraw_consent / erase_subject_data (confirm with the user). generate_ropa, compliance_checklist, log_breach. Responses you read may be redacted ([redacted], [email]): that is the instance's privacy.mcpPersonalData setting; don't try to work around it.
Every edit returns the new revision, an outline and open problems; publishing is blocked until errors are fixed. Read get_survey_format before writing survey JSON by hand.`;

export function allTools(ctx: Ctx): ToolDef[] {
  return [...designTools(ctx), ...lookTools(ctx), ...logicTools(ctx), ...dataTools(ctx), ...versionTools(ctx), ...analyticsTools(ctx), ...layoutTools(ctx), ...pdfTools(ctx), ...collectTools(ctx), ...mailTools(ctx), ...adminTools(ctx), ...privacyTools(ctx)];
}

/**
 * Checks shared by MCP and the web's /api/tools: the caller's per-survey access, and an audit entry for every
 * call of a tool that returns personal data (who, which tool, which survey, with what access).
 */
export async function beforeTool(ctx: Ctx, t: ToolDef, args: Record<string, unknown>): Promise<void> {
  const surveyId = typeof args.surveyId === "string" ? args.surveyId : null;
  if (t.privacy && ctx.privacyAdmin === false) throw new ToolError(`${t.name} needs an admin or a privacy officer.`, undefined, 403);
  if (surveyId && ctx.surveyAccess && !ctx.surveyAccess(surveyId, !t.readOnly)) throw new ToolError(`You don't have ${t.readOnly ? "access to" : "edit access to"} survey '${surveyId}'.`, undefined, 403);
  if (t.personal) {
    const mode = await personalMode(ctx);
    await ctx.store.audit(ctx.actor ?? "mcp", "read_personal_data", surveyId ?? (typeof args.responseId === "string" ? args.responseId : t.name), { tool: t.name, access: mode });
  }
}

const isImage = (v: unknown): v is { mimeType: string; data: string } => !!v && typeof v === "object" && typeof (v as { data?: unknown }).data === "string" && /^image\//.test(String((v as { mimeType?: unknown }).mimeType));

/** The package version (dist/server.js sits next to ../package.json, also in the npm tarball). */
export const VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

/** allow: only these tools (the /mcp endpoint limits them to the access token's role). */
export function createServer(ctx: Ctx, version = VERSION, allow?: (t: ToolDef) => boolean): Server {
  const tools = allow ? allTools(ctx).filter(allow) : allTools(ctx);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const server = new Server({ name: "wexmira", version }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
  // Name the agent in the audit log: "mcp:<client name>/<version>" from the MCP handshake (stdio).
  server.oninitialized = () => {
    const c = server.getClientVersion();
    if (c && (!ctx.actor || ctx.actor === "mcp")) ctx.actor = `mcp:${c.name}/${c.version}`.slice(0, 120);
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: jsonSchemaFor(t) as { type: "object" },
      annotations: { title: t.title, readOnlyHint: t.readOnly ?? false, destructiveHint: t.destructive ?? false, openWorldHint: t.name.includes("mail") || t.name.includes("send") },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const t = byName.get(req.params.name);
    if (!t) return { isError: true, content: [{ type: "text" as const, text: `Unknown tool '${req.params.name}'` }] };
    const args = t.input.safeParse(req.params.arguments ?? {});
    if (!args.success) {
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: "Invalid arguments", issues: args.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) }, null, 2) }] };
    }
    try {
      await beforeTool(ctx, t, args.data as Record<string, unknown>);
      const result = await t.handler(args.data);
      // A result with image { mimeType, data } (preview_survey_screenshot) is sent as a real MCP image the agent can look at.
      if (result && typeof result === "object" && "image" in result && isImage((result as { image: unknown }).image)) {
        const { image, ...rest } = result as { image: { mimeType: string; data: string } };
        return { content: [{ type: "image" as const, data: image.data, mimeType: image.mimeType }, { type: "text" as const, text: JSON.stringify(rest, null, 2) }] };
      }
      return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
    } catch (e) {
      const known = e instanceof ToolError || e instanceof StoreError;
      const body = { error: e instanceof Error ? e.message : String(e), ...(known && (e as ToolError).details ? { details: (e as ToolError).details } : {}) };
      if (!known) console.error(`[wexmira] ${t.name} failed:`, e);
      return { isError: true, content: [{ type: "text" as const, text: JSON.stringify(body, null, 2) }] };
    }
  });
  return server;
}

export { ToolError, edit, personalMode, visibleResponses, type Ctx, type EditResult } from "./context.js";
export { exportData, type ExportArgs } from "./tools/data.js";
export { makePdf, PdfArgs } from "./tools/pdf.js";
export { dashboardPayload, dashboardRender, shareUrl, type DashboardPayload } from "./tools/layout.js";
export { systemHealth } from "./tools/admin.js";
export { handleMcpHttp } from "./http.js";
export type { ToolDef } from "./registry.js";
