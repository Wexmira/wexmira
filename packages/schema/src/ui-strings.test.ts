import assert from "node:assert/strict";
import { test } from "node:test";
import { UI_LANGUAGES, UI_STRINGS, localizeMessage, uiText } from "./index.js";

test("every UI language has every string, with the same {placeholders}", () => {
  const keys = Object.keys(UI_STRINGS.en);
  assert.deepEqual(UI_LANGUAGES, ["en", "si", "ta"]);
  for (const lang of UI_LANGUAGES) {
    const table = UI_STRINGS[lang] as Record<string, string>;
    assert.deepEqual(Object.keys(table).sort(), [...keys].sort(), lang);
    for (const k of keys) {
      const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      assert.equal(ph(table[k]!), ph((UI_STRINGS.en as Record<string, string>)[k]!), `${lang}.${k}`);
    }
  }
});

test("uiText fills values and falls back by base tag, then English", () => {
  assert.equal(uiText("si", "next"), "ඊළඟ");
  assert.equal(uiText("si-LK", "pageOf", { n: 2, total: 5 }), "පිටුව 2 / 5");
  assert.equal(uiText("fr", "back"), "Back");
});

test("engine messages are shown in the respondent's language", () => {
  assert.equal(localizeMessage("This question is required", "si"), "මෙම ප්‍රශ්නයට පිළිතුරු දීම අනිවාර්යයි");
  assert.equal(localizeMessage("Choose at least 2", "ta"), "குறைந்தது 2 தேர்ந்தெடுக்கவும்");
  assert.equal(localizeMessage("Expected 1 to 5", "si"), "1 සිට 5 දක්වා");
  assert.equal(localizeMessage("Something new", "si"), "Something new");
  assert.equal(localizeMessage("This question is required", "en"), "This question is required");
});
