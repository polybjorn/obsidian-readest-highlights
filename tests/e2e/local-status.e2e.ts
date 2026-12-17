import { browser, expect } from "@wdio/globals";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SECOND_BOOK, freshLibrary, runCommand, startTest, waitForNotice } from "./helpers";

const notDownloaded = (title: string) =>
  `Readest: 1 book isn't downloaded on this device yet: "${title}".`;
const READ_ELSEWHERE = `Readest: 1 book was read on another device since last opened here and may have newer highlights: "Second Book".`;

// Plays Readest Cloud's side: a row for a book this device never opened, and
// a reading position the phone moved for one it did. Each test names its own
// cloud book, since the plugin remembers the books a sync already reported for
// as long as it runs, across tests.
function cloudLibrary(title: string): string {
  const library = freshLibrary();
  const path = join(library, "library.json");
  const rows = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>[];
  for (const row of rows) if (row.hash === SECOND_BOOK) row.progress = [40, 120];
  rows.push({
    hash: "e2e0000000000000000000000000003",
    format: "EPUB",
    title,
    createdAt: 3,
    progress: [12, 300],
  });
  writeFileSync(path, JSON.stringify(rows));
  return library;
}

async function noticeTexts(): Promise<string[]> {
  return browser.execute(() =>
    [...document.querySelectorAll(".notice")].map((n) => n.textContent ?? ""),
  );
}

async function quietSync(): Promise<void> {
  await browser.executeObsidian(async ({ plugins }) => {
    const plugin = plugins.readestHighlights as unknown as {
      syncAll(o: { quiet: boolean }): Promise<void>;
    };
    await plugin.syncAll({ quiet: true });
  });
}

describe("Books whose highlights are not on this device", function () {
  it("names them after a manual sync", async function () {
    await startTest(cloudLibrary("Cloud Book"));
    await runCommand("sync-all-books");
    await waitForNotice("Readest: 2 created, 0 updated (2 books)");
    await waitForNotice(notDownloaded("Cloud Book"));
    await waitForNotice(READ_ELSEWHERE);
  });

  it("names only new not-downloaded books after a quiet sync", async function () {
    await startTest(cloudLibrary("Quiet Book"));
    await quietSync();
    await waitForNotice(notDownloaded("Quiet Book"));
    expect((await noticeTexts()).join("\n")).not.toContain("read on another device");

    await quietSync();
    expect((await noticeTexts()).join("\n")).not.toContain("isn't downloaded");
  });
});

describe("Copy debug info", function () {
  // Home-folder redaction is covered by tests/debug-info.test.ts: the test
  // library here lives in /tmp, outside any home folder.
  it("copies versions, library counts and changed settings", async function () {
    await startTest(cloudLibrary("Debug Book"), { showColor: true });
    await runCommand("copy-debug-info");
    await waitForNotice("Readest: debug info copied");
    const text = await browser.executeObsidian(() => navigator.clipboard.readText());
    expect(text).toContain("Library: 3 books, 2 with highlights, 1 not downloaded on this device, 1 read on another device");
    expect(text).toContain("- showColor: true");
    expect(text).toMatch(/^Plugin: \d+\.\d+\.\d+\nObsidian: \d/);
  });
});
