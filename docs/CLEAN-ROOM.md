# Clean-room policy

Wexmira aims for feature parity with SurveyJS (Form Library, Survey Creator, Dashboard, PDF Generator). The Creator, Dashboard and PDF Generator are commercial products. We build our own implementation and never copy theirs.

**Rules for every contributor, human or AI agent:**

1. **Never** copy, paste, translate or closely paraphrase source code from SurveyJS commercial packages (`survey-creator-*`, `survey-analytics`, `survey-pdf`) or from any other proprietary product. Don't open their source while working on the matching feature here.
2. The MIT-licensed SurveyJS Form Library may be *used* as a reference for **behaviour** through its public documentation and demos (what a feature does, not how it's coded). Our code, names, data format and UI are our own.
3. Our survey JSON format is deliberately different from SurveyJS's (explicit `type`s, JSON conditions instead of expression strings, `logic` rules per page, `quotas`). An importer that *reads* SurveyJS JSON files (a public data format) is allowed and planned (M1).
4. Third-party libraries must have permissive or weak-copyleft licences (MIT, BSD, ISC, Apache-2.0, MPL-2.0). Check before adding a dependency; no "source-available" or non-commercial licences.
5. The SPSS `.sav` writer follows the public GNU PSPP documentation of the system-file format. PSPP itself is GPL: read its documentation, not its source.
6. If you're unsure, ask before writing the code, and note in the pull request where the idea came from.
