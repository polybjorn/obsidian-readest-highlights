// Run by library-check.sh, never by the suite or CI: what a sync does with a
// library Readest itself wrote. Asserts what holds for any library, and saves
// the rest to /out for a person to read.
import { browser, expect } from "@wdio/globals";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "node:process";
import { notesIn, openNote, openSettings, pluginSettings, readNote, runCommand, startTest, writeNote } from "./helpers";

const OUT = "/out";
const COMMENT = "> [!comment] Mine\n> Typed in Obsidian";
const DONE = /^Readest: (\d+) created, (\d+) updated(?:, (\d+) failed)? \((\d+) books\)$/;
const FAILED = /failed|could not|newer than this plugin|share a book hash/;

type Recorder = typeof window & { seenNotices?: string[] };

// Notices time out on their own, some before a large library is done syncing.
async function recordNotices(): Promise<void> {
  await browser.execute(() => {
    const w = window as Recorder;
    w.seenNotices = [];
    const seen = new WeakSet<Element>();
    new MutationObserver((changes) => {
      for (const change of changes) {
        for (const node of change.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          for (const el of [node, ...node.querySelectorAll<HTMLElement>("*")]) {
            if (!el.matches(".notice")) continue;
            // Obsidian adds a notice still showing again with the next one.
            if (seen.has(el)) continue;
            seen.add(el);
            w.seenNotices?.push(el.textContent ?? "");
          }
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
}

const takeNotices = () => browser.execute(() => (window as Recorder).seenNotices?.splice(0) ?? []);

async function sync() {
  const notices: string[] = [];
  await runCommand("sync-all-books");
  await browser.waitUntil(
    async () => {
      notices.push(...(await takeNotices()));
      return notices.some((n) => DONE.test(n) || n.startsWith("Readest sync failed"));
    },
    { timeout: 240_000, timeoutMsg: "The sync never finished" },
  );
  // The notices about books not on this device follow the count.
  await browser.pause(1000);
  notices.push(...(await takeNotices()));
  expect(notices.filter((n) => FAILED.test(n))).toEqual([]);
  const [, created, updated, , books] = notices.map((n) => DONE.exec(n)).find((m) => m !== null)!;
  return { notices, created: Number(created), updated: Number(updated), books: Number(books) };
}

async function allNotes(folder: string): Promise<Record<string, string>> {
  const notes: Record<string, string> = {};
  for (const path of await notesIn(folder)) notes[path] = await readNote(path);
  return notes;
}

async function shoot(name: string): Promise<void> {
  await browser.saveScreenshot(join(OUT, "screenshots", `${name}.png`));
}

describe("Real Readest library", function () {
  this.timeout(600_000);

  it("syncs, changes nothing on a second sync, and keeps a typed comment", async function () {
    mkdirSync(join(OUT, "screenshots"), { recursive: true });
    const settingsFile = join(OUT, "settings.json");
    const saved = existsSync(settingsFile)
      ? (JSON.parse(readFileSync(settingsFile, "utf8")) as Record<string, unknown>)
      : {};
    // App links and block IDs on, so the notes hold links to try by hand and
    // places for a comment.
    await startTest(env.READEST_LIBRARY!, { ...saved, readestLink: "app", highlightBlockIds: true });
    await recordNotices();
    const folder = String((await pluginSettings()).outputFolder);

    const first = await sync();
    expect(first.books).toBeGreaterThan(0);
    expect(first.created).toBe(first.books);
    const notes = await allNotes(folder);
    expect(Object.keys(notes).length).toBe(first.books);
    const base = await browser.executeObsidian(({ app }) =>
      (app.vault.adapter as unknown as { getBasePath(): string }).getBasePath(),
    );
    cpSync(join(base, folder), join(OUT, "notes"), { recursive: true });

    const second = await sync();
    expect([second.created, second.updated]).toEqual([0, 0]);
    expect(await allNotes(folder)).toEqual(notes);

    const [path, note] = Object.entries(notes).find(([, n]) => /\^rdst-[a-z0-9-]+\n/.test(n))!;
    const id = /\^rdst-[a-z0-9-]+\n/.exec(note)!;
    const at = id.index + id[0].length;
    const commented = `${note.slice(0, at)}\n${COMMENT}\n${note.slice(at)}`;
    await writeNote(path, commented);
    const third = await sync();
    expect(third.created).toBe(0);
    expect(await readNote(path)).toBe(commented);

    await runCommand("copy-debug-info");
    await browser.waitUntil(async () => (await takeNotices()).some((n) => n.includes("debug info copied")));
    const debug = await browser.executeObsidian(() => navigator.clipboard.readText());
    writeFileSync(
      join(OUT, "report.txt"),
      ["First sync:", ...first.notices, "", "Second sync:", ...second.notices, "", debug, ""].join("\n"),
    );

    await openNote(path, "preview");
    await browser.pause(1000);
    await shoot("note");
  });

  for (const page of ["Setup", "Heading", "Frontmatter", "Rendering"]) {
    it(`shows the ${page} settings`, async function () {
      await startTest(env.READEST_LIBRARY!);
      await openSettings(page);
      await browser.pause(500);
      // A page is taller than the window, so one shot per screenful.
      for (let n = 1; n <= 10; n++) {
        await shoot(`settings-${page.toLowerCase()}-${n}`);
        const more = await browser.execute(() => {
          const el = [...document.querySelectorAll<HTMLElement>(".mod-settings *")].find(
            (e) => e.scrollHeight > e.clientHeight + 4 && getComputedStyle(e).overflowY === "auto" && e.querySelector(".setting-item"),
          );
          if (!el) return false;
          const before = el.scrollTop;
          el.scrollTop += el.clientHeight - 40;
          return el.scrollTop > before;
        });
        if (!more) break;
        await browser.pause(200);
      }
    });
  }
});
