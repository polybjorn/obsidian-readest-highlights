import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { addRelease, lacksEntry, readEntryFiles, releaseNotes, unreleased } from "../scripts/changelog";

const changelog = `# Changelog

## [1.2.0] - 2026-01-02

### Fixed

- An old bug.

## [1.1.0] - 2026-01-01

### Added

- The first sync.

[1.1.0]: https://example.com/1.1.0
`;

const entries = [{ name: "7.added.md", text: "A new setting.\n" }];

void test("a stable tag's notes are its own section", () => {
  assert.equal(releaseNotes(changelog, "1.2.0", entries), "### Fixed\n\n- An old bug.");
});

void test("a section's notes stop at a link reference", () => {
  assert.equal(releaseNotes(changelog, "1.1.0", entries), "### Added\n\n- The first sync.");
});

void test("a beta's notes are the entry files", () => {
  assert.equal(releaseNotes(changelog, "1.3.0-beta.1", entries), "### Added\n\n- A new setting.");
});

void test("a stable tag with no section, or a beta with no entry files, has no notes", () => {
  assert.equal(releaseNotes(changelog, "1.3.0", entries), "");
  assert.equal(releaseNotes(changelog, "1.3.0-beta.1", []), "");
});

void test("entries are grouped by category, a list file as it is and other text as one entry", () => {
  const files = [
    { name: "3.fixed.md", text: "A bug.\nMore on it.\n" },
    { name: "table-keys.added.md", text: "- One key.\n- Another key.\n" },
    { name: "9.fixed.md", text: "Another bug.\n" },
  ];
  assert.equal(
    unreleased(files),
    "### Added\n\n- One key.\n- Another key.\n\n### Fixed\n\n- A bug.\n  More on it.\n- Another bug.",
  );
});

void test("a misnamed or empty entry file is refused", () => {
  assert.throws(() => unreleased([{ name: "7.bugfix.md", text: "A bug." }]), /7\.bugfix\.md/);
  assert.throws(() => unreleased([{ name: "notes.md", text: "A bug." }]), /notes\.md/);
  assert.throws(() => unreleased([{ name: "7.fixed.md", text: " \n" }]), /empty/);
});

void test("a release adds the entries above the newest section and becomes its tag's notes", () => {
  const released = addRelease(changelog, "1.3.0", "2026-02-01", entries);
  assert.ok(released.startsWith("# Changelog\n\n## [1.3.0] - 2026-02-01\n\n### Added\n"));
  assert.ok(released.endsWith(changelog.slice(changelog.indexOf("## [1.2.0]"))));
  assert.equal(releaseNotes(released, "1.3.0", []), unreleased(entries));
});

void test("a release needs entries, a new X.Y.Z version and no [Unreleased] section", () => {
  assert.throws(() => addRelease(changelog, "1.3.0", "2026-02-01", []), /No entries/);
  assert.throws(() => addRelease(changelog, "1.2.0", "2026-02-01", entries), /already has/);
  assert.throws(() => addRelease(changelog, "v1.3.0", "2026-02-01", entries), /not X\.Y\.Z/);
  assert.throws(() => addRelease(`## [Unreleased]\n\n${changelog}`, "1.3.0", "2026-02-01", entries), /Unreleased/);
});

void test("the repo's own entry files parse, and none waits in CHANGELOG.md", () => {
  unreleased(readEntryFiles());
  assert.doesNotMatch(readFileSync("CHANGELOG.md", "utf8"), /^## \[Unreleased\]/m);
});

void test("a feat or fix PR changing the plugin needs a changelog entry", () => {
  assert.equal(lacksEntry("fix: keep a comment on re-sync", [], ["src/renderer.ts", "tests/renderer.test.ts"]), true);
  assert.equal(lacksEntry("feat(settings): add an option", [], ["styles.css"]), true);
  assert.equal(lacksEntry("fix: keep a comment on re-sync", [], ["src/renderer.ts", "changelog.d/12.fixed.md"]), false);
  assert.equal(lacksEntry("fix: a bug", [], ["src/renderer.ts", "changelog.d/README.md"]), true);
});

void test("the no-changelog label, other PR types and other paths need no entry", () => {
  assert.equal(lacksEntry("fix: correct a hint", ["no-changelog"], ["src/settings.ts"]), false);
  assert.equal(lacksEntry("refactor: split a module", [], ["src/settings.ts"]), false);
  assert.equal(lacksEntry("feat: record the sync GIF", [], ["docs/settings.md", "scripts/record-sync.mjs"]), false);
});
