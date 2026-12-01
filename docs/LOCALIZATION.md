# Localisation

Two layers:

1. **Survey texts** (titles, options, endings, messages) are part of the survey: any `LocalizedText` can be `{ "en": "...", "si": "...", "ta": "..." }`. Edit them in the web **Translations** tab (side by side, CSV export/import for translators) or with the MCP tools `get_translations` / `set_translation`. A survey offers the languages in `languages`; respondents switch on the page or open the link with `?lang=si`.
2. **Respondent UI strings** (Start, Next, Back, Submit, Other, Yes/No, NPS end labels, closed/invitation pages, required and validation messages) come from `packages/schema/src/ui-strings.ts` in **English, Sinhala and Tamil**. Other languages fall back to English. A survey text always wins over a default (for example a welcome page's own button label). Engine messages stay English in the API (agents read them); the runner translates them with `localizeMessage()`.

Adding a UI language: copy the `en` block in `ui-strings.ts`, translate every value and keep the `{n}`-style placeholders (a test checks that every language has every key and the same placeholders).

**Review needed:** the Sinhala and Tamil strings were written for Wexmira (1 Dec 2026) and should be checked by a native speaker before a large field launch.

PDFs print with Chrome/Edge, so Sinhala and Tamil are shaped correctly; on Linux servers install a font that covers them (for example `fonts-noto-core`, or Noto Sans Sinhala and Noto Sans Tamil).
