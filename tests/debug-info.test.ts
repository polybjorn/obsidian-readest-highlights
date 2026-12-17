import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDebugInfo } from "../src/debug-info";
import { DEFAULT_SETTINGS } from "../src/settings";

const base = {
  pluginVersion: "1.11.0",
  obsidianVersion: "1.13.0",
  platform: "win32 10.0.19045",
  defaults: DEFAULT_SETTINGS,
};

void test("lists only changed settings, with the home folder replaced", () => {
  const settings = {
    ...structuredClone(DEFAULT_SETTINGS),
    booksDirs: ["C:\\Users\\Anna\\AppData\\Roaming\\com.bilingify.readest\\Readest\\Books"],
    showColor: true,
  };
  const text = buildDebugInfo({
    ...base,
    home: "C:\\Users\\Anna",
    settings,
    library: { books: 12, withHighlights: 4, notDownloaded: 5, readElsewhere: 1 },
  });
  assert.equal(
    text,
    [
      "Plugin: 1.11.0",
      "Obsidian: 1.13.0",
      "OS: win32 10.0.19045",
      "Library: 12 books, 4 with highlights, 5 not downloaded on this device, 1 read on another device since last opened here",
      "Settings changed from defaults:",
      `- booksDirs: ["~\\\\AppData\\\\Roaming\\\\com.bilingify.readest\\\\Readest\\\\Books"]`,
      "- showColor: true",
    ].join("\n"),
  );
  assert.ok(!text.includes("Anna"));
});

void test("a library read error is reported, redacted, instead of counts", () => {
  const text = buildDebugInfo({
    ...base,
    home: "/home/anna",
    settings: structuredClone(DEFAULT_SETTINGS),
    library: "library.json not found at /home/anna/.local/share/Readest/Books/library.json",
  });
  assert.match(text, /Library: could not be read: library.json not found at ~\/\.local/);
  assert.match(text, /Settings: all defaults/);
  assert.ok(!text.includes("anna"));
});
