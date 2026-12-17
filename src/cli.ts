// Command-line "Sync all books to folder" for running without Obsidian, from a
// scheduled job. Not part of the plugin bundle; run from a checkout:
//
//   node_modules/.bin/tsx src/cli.ts --vault <vault> --settings <data.json> [--dry-run]
//
// Reads the plugin's own settings file so notes match what the plugin writes.
// The plugin borrows pdf.js from Obsidian; here it is the pdfjs-dist dev
// dependency, so PDF chapter titles come out the same.
import { existsSync } from "fs";
import { mkdir, readFile, readdir, writeFile } from "fs/promises";
import { dirname, join } from "path";
import { pathToFileURL } from "url";
import { parseArgs } from "util";
import { syncCover } from "./covers";
import { DEFAULT_SETTINGS, resolveBooksDir, type ReadestSettings } from "./config";
import { buildAnnotationFilter } from "./filters";
import type { PdfJs } from "./pdf-nav";
import { loadBooksWithAnnotations } from "./readest";
import {
  bookFilename,
  optionsFromSettings,
  renderBookNote,
  replaceHighlightsSection,
} from "./renderer";
import type { ParsedBook } from "./types";

type Action = "created" | "updated" | "unchanged";

// Obsidian's normalizePath, minus the bits that only matter for user input.
function normalizePath(p: string): string {
  return p
    .replace(/[\\/]+/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .normalize("NFC");
}

async function exists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

function frontmatterHash(text: string): string | null {
  const fm = /^---\n([\s\S]*?)\n---/.exec(text);
  if (!fm) return null;
  const m = /^readest-hash:\s*["']?([^"'\s]+)["']?\s*$/m.exec(fm[1] ?? "");
  return m?.[1] ?? null;
}

// Vault-relative paths of every note in the output folder, keyed by the
// readest-hash in its frontmatter, as the plugin's buildHashIndex does.
async function buildHashIndex(
  vault: string,
  folder: string,
): Promise<Map<string, string>> {
  const index = new Map<string, string>();
  const walk = async (rel: string) => {
    let entries;
    try {
      entries = await readdir(join(vault, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const childRel = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(childRel);
      else if (e.name.endsWith(".md")) {
        const hash = frontmatterHash(await readFile(join(vault, childRel), "utf-8"));
        if (!hash) continue;
        if (index.has(hash)) {
          console.warn(`duplicate readest-hash ${hash}: ${childRel}`);
        } else {
          index.set(hash, childRel);
        }
      }
    }
  };
  await walk(folder);
  return index;
}

// syncCover only passes back what getFileByPath returned, so a bare path
// object stands in for Obsidian's TFile.
function coverVault(
  vault: string,
  dryRun: boolean,
): Parameters<typeof syncCover>[0] {
  const write = async (f: { path: string } | string, data: ArrayBuffer) => {
    if (dryRun) return;
    const abs = join(vault, typeof f === "string" ? f : f.path);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, new Uint8Array(data));
  };
  return {
    getFileByPath: (path: string) =>
      existsSync(join(vault, path)) ? { path } : null,
    readBinary: async (f: { path: string }) =>
      new Uint8Array(await readFile(join(vault, f.path))).buffer,
    modifyBinary: write,
    createBinary: write,
  } as unknown as Parameters<typeof syncCover>[0];
}

export async function syncVault(
  vault: string,
  settings: ReadestSettings,
  { booksDir, dryRun = false }: { booksDir: string; dryRun?: boolean },
): Promise<{ counts: Record<Action, number>; failed: number; books: number }> {
  const books = await loadBooksWithAnnotations(booksDir, {
    filter: buildAnnotationFilter(settings.annotationFilter),
    // The legacy build is the one that runs under Node without a DOM.
    loadPdf: async () =>
      (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as PdfJs,
    onUnreadableHighlights: (n) =>
      console.warn(`${n} highlight(s) could not be read; Readest's format may have changed`),
    onLocalStatus: ({ notDownloaded, readElsewhere }) => {
      for (const t of notDownloaded) console.warn(`not downloaded in Readest yet: "${t}"`);
      for (const t of readElsewhere) console.warn(`read on another device, may be out of date: "${t}"`);
    },
    onNewerSchemaVersion: (v) =>
      console.warn(`config version ${v.join(", ")} is newer than this code supports`),
  });

  const outputFolder = normalizePath(settings.outputFolder);
  const coverFolder = settings.coverFolder ? normalizePath(settings.coverFolder) : "";
  const opts = optionsFromSettings(settings);
  const index = await buildHashIndex(vault, outputFolder);
  const usedPaths = new Set<string>();
  const counts: Record<Action, number> = { created: 0, updated: 0, unchanged: 0 };
  let failed = 0;

  const freePath = async (base: string, suffix: string): Promise<string> => {
    const tag = suffix ? ` (${suffix})` : "";
    for (let n = 1; n <= 10000; n++) {
      const candidate = normalizePath(`${base}${tag}${n === 1 ? "" : ` ${n}`}.md`);
      if (!usedPaths.has(candidate) && !(await exists(join(vault, candidate)))) {
        return candidate;
      }
    }
    throw new Error(`no free path for "${base}"`);
  };

  const writeBook = async (book: ParsedBook): Promise<[Action, string]> => {
    const parsed: ParsedBook = coverFolder
      ? {
          ...book,
          cover: await syncCover(
            coverVault(vault, dryRun),
            booksDir,
            book.book.hash,
            coverFolder,
          ),
        }
      : book;
    const filename = bookFilename(parsed.book, settings.filenameTemplate);
    let target = normalizePath(`${outputFolder}/${filename}`);
    let matched = index.get(parsed.book.hash) ?? null;
    if (!matched && (await exists(join(vault, target)))) {
      const otherHash = frontmatterHash(await readFile(join(vault, target), "utf-8"));
      if (usedPaths.has(target) || (otherHash && otherHash !== parsed.book.hash)) {
        target = await freePath(
          `${outputFolder}/${filename.replace(/\.md$/, "")}`,
          parsed.book.hash.slice(0, 8),
        );
      } else {
        matched = target;
      }
    }

    if (matched) {
      usedPaths.add(matched);
      const current = await readFile(join(vault, matched), "utf-8");
      const next = settings.preserveManualEdits
        ? replaceHighlightsSection(
            current,
            parsed.book,
            parsed.annotations,
            opts,
            parsed.cover,
          )
        : renderBookNote(parsed, opts);
      if (next === current) return ["unchanged", matched];
      if (!dryRun) await writeFile(join(vault, matched), next);
      return ["updated", matched];
    }

    if (!dryRun) {
      await mkdir(dirname(join(vault, target)), { recursive: true });
      await writeFile(join(vault, target), renderBookNote(parsed, opts), { flag: "wx" });
    }
    index.set(parsed.book.hash, target);
    usedPaths.add(target);
    return ["created", target];
  };

  for (const book of books) {
    try {
      const [action, path] = await writeBook(book);
      counts[action]++;
      if (action !== "unchanged") process.stdout.write(`${action}: ${path}\n`);
    } catch (e) {
      // One bad book must not drop the rest of the batch.
      failed++;
      console.error(`failed: "${book.book.title}": ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return { counts, failed, books: books.length };
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      vault: { type: "string" },
      settings: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  if (!values.vault || !values.settings) {
    console.error("usage: cli.ts --vault <dir> --settings <data.json> [--dry-run]");
    return 2;
  }
  const saved = JSON.parse(
    await readFile(values.settings, "utf-8"),
  ) as Partial<ReadestSettings>;
  const settings: ReadestSettings = Object.assign(
    structuredClone(DEFAULT_SETTINGS),
    saved,
  );
  const { counts, failed, books } = await syncVault(values.vault, settings, {
    booksDir: await resolveBooksDir(settings),
    dryRun: values["dry-run"],
  });
  process.stdout.write(
    `${values["dry-run"] ? "[dry run] " : ""}${counts.created} created, ${counts.updated} updated, ` +
      `${counts.unchanged} unchanged, ${failed} failed (${books} books)\n`,
  );
  return failed > 0 ? 1 : 0;
}

// Run only as a script, so tests can import syncVault.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main().then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : String(e));
      process.exit(1);
    },
  );
}
