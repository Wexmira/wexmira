# apps/web (not built yet)

React 19 + Vite app with three areas, all using `@wexmira/schema` (engine + ops) so the UI and MCP behave the same:

- **Runner** (M2): the respondent page at `/s/:surveyId`, mobile-first, accessible, themes, multi-language, partial save.
- **Creator** (M3): drag-and-drop designer, property panel, logic and quota editors, translations, theme editor, preview, JSON editor, undo/redo.
- **Dashboard** (M5): charts per question, cross-filters, NPS/CSAT/CES, cross-tabs, response table, exports.

See docs/PLAN.md.
