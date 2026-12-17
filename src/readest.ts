import { readFile } from "fs/promises";
import { join } from "path";
import { chapterForCfi, readNavChapters } from "./nav";
import { chapterForPage, readPdfChapters, type PdfJs } from "./pdf-nav";
import type {
  ParsedBook,
  ReadestAnnotation,
  ReadestBookConfig,
  ReadestLibraryBook,
} from "./types";

// A highlight Readest considers real (it carries a `style`) but that we cannot
// render: it has neither selected `text` nor a `note`. On healthy Readest data
// this never happens. When it does, it means a field this plugin reads was
// renamed or moved, i.e. the booknote format changed under us - which is the
// only situation where "update the plugin" is the right advice. We deliberately
// do NOT gate on `schemaVersion`: Readest bumps it for changes that never touch
// the booknotes we read (v1->v2 unified split records, v2->v3 changed
// searchConfig), so a version check cries wolf on every bump.
function isUnrenderable(a: ReadestAnnotation): boolean {
  return (
    a.style != null &&
    (a.text ?? "").trim() === "" &&
    (a.note ?? "").trim() === ""
  );
}

// Highest Readest config schemaVersion this plugin has been verified against.
// As of Readest HEAD (2026-06) booknotes live inline in <hash>/config.json's
// `booknotes` field across schemaVersion 1-3, and no annotation field has been
// renamed. A future version could relocate or rename that array, leaving us to
// import 0 highlights with no other signal (the unrenderable-highlight tripwire
// only fires when annotations are present but unreadable). We key the warning
// off the outcome, not the number: a newer version only warns when it yields no
// readable highlights at all, so a benign bump (as v2->v3 was) stays quiet even
// if this constant is left stale.
export const KNOWN_SCHEMA_VERSION = 3;

function isEnoent(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    (e as { code?: string }).code === "ENOENT"
  );
}

function parseJsonFile<T>(raw: string, path: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new Error(`Failed to parse ${path}: ${reason}`);
  }
}

export async function readLibrary(
  booksDir: string,
): Promise<ReadestLibraryBook[]> {
  const libraryPath = join(booksDir, "library.json");
  try {
    const raw = await readFile(libraryPath, "utf-8");
    const parsed = parseJsonFile<unknown>(raw, libraryPath);
    if (!Array.isArray(parsed)) {
      const got = parsed === null ? "null" : typeof parsed;
      throw new Error(
        `library.json at ${libraryPath} is not a JSON array (got ${got}); Readest's library format may have changed. Update the plugin if highlights are missing.`,
      );
    }
    return parsed as ReadestLibraryBook[];
  } catch (e) {
    if (isEnoent(e)) {
      throw new Error(`library.json not found at ${libraryPath}`);
    }
    throw e;
  }
}

export async function readBookConfig(
  booksDir: string,
  hash: string,
): Promise<ReadestBookConfig | null> {
  const configPath = join(booksDir, hash, "config.json");
  try {
    const raw = await readFile(configPath, "utf-8");
    return parseJsonFile<ReadestBookConfig>(raw, configPath);
  } catch (e) {
    if (isEnoent(e)) return null;
    throw e;
  }
}

// Readest Cloud adds a book to library.json and fetches its cover, but writes
// its config.json, and later merges highlights made on other devices into it,
// only when the book is opened in Readest. Until then the plugin reads no
// highlights, or an older set, with nothing else to show for it.
export interface LocalStatus {
  // In the library, but Readest has not created its config.json here yet.
  notDownloaded: string[];
  // Read on another device since it was last opened here, so its highlights
  // may be out of date.
  readElsewhere: string[];
}

// The library row's progress comes from the cloud, while config.json's only
// changes when the book is open here; a local save copies one into the other.
// So a difference means another device moved the reading position. A row with
// no progress says nothing (older Readest rows lack it), so it never flags.
function readSinceOpenedHere(
  rowProgress: [number, number] | null | undefined,
  configProgress: [number, number] | undefined,
): boolean {
  if (!Array.isArray(rowProgress)) return false;
  if (!Array.isArray(configProgress)) return true;
  return (
    rowProgress[0] !== configProgress[0] || rowProgress[1] !== configProgress[1]
  );
}

// Names the first few books so the user knows which to open; a bare count
// leaves them to work that out from the whole library.
function titleList(titles: string[], shown = 3): string {
  const quoted = titles.slice(0, shown).map((t) => `"${t}"`).join(", ");
  const rest = titles.length - shown;
  return rest > 0 ? `${quoted} and ${rest} more` : quoted;
}

export function notDownloadedMessage(titles: string[]): string {
  const n = titles.length;
  return `Readest: ${n} ${n === 1 ? "book isn't" : "books aren't"} downloaded on this device yet: ${titleList(titles)}. Open ${n === 1 ? "it" : "them"} in Readest to bring in ${n === 1 ? "its" : "their"} highlights.`;
}

export function readElsewhereMessage(titles: string[]): string {
  const n = titles.length;
  return `Readest: ${n} ${n === 1 ? "book was" : "books were"} read on another device since last opened here and may have newer highlights: ${titleList(titles)}. Open ${n === 1 ? "it" : "them"} in Readest to update.`;
}

export async function loadBooksWithAnnotations(
  booksDir: string,
  {
    includeDeleted = false,
    onlyWithAnnotations = true,
    filter,
    onUnreadableHighlights,
    onNewerSchemaVersion,
    onLocalStatus,
    loadPdf,
  }: {
    includeDeleted?: boolean;
    onlyWithAnnotations?: boolean;
    filter?: (a: ReadestAnnotation) => boolean;
    onUnreadableHighlights?: (count: number) => void;
    onNewerSchemaVersion?: (versions: number[]) => void;
    // Called once per load, also when both lists are empty, so a caller can
    // tell "nothing missing" from "not checked".
    onLocalStatus?: (status: LocalStatus) => void;
    // pdf.js loader for PDF chapter titles (Obsidian's loadPdfJs). Without
    // one, PDFs get no chapters, as before.
    loadPdf?: () => Promise<PdfJs>;
  } = {},
): Promise<ParsedBook[]> {
  const library = await readLibrary(booksDir);
  const eligible = library.filter(
    (book) => includeDeleted || book.deletedAt == null,
  );

  // A library entry with no usable hash can't locate its config.json (it would
  // crash path.join) and breaks note matching downstream. Drop and report them
  // rather than fail the whole sync opaquely.
  const usable = eligible.filter(
    (book) => typeof book.hash === "string" && book.hash !== "",
  );
  const skipped = eligible.length - usable.length;
  if (skipped > 0) {
    console.debug(
      `[readest-highlights] ${skipped} Readest library entr(ies) had no usable hash and were skipped.`,
    );
  }

  // Readest hashes are content-derived, so a genuine duplicate (same book
  // imported twice) is possible; both would read the same config and write to
  // the same note. Surface it instead of silently importing twice.
  const seenHashes = new Set<string>();
  const duplicateHashes = new Set<string>();
  for (const book of usable) {
    if (seenHashes.has(book.hash)) duplicateHashes.add(book.hash);
    else seenHashes.add(book.hash);
  }
  if (duplicateHashes.size > 0) {
    console.debug(
      `[readest-highlights] ${duplicateHashes.size} duplicate book hash(es) in library.json; those books may import more than once.`,
    );
  }

  const pairs = await Promise.all(
    usable.map(async (book) => ({
      book,
      config: await readBookConfig(booksDir, book.hash),
    })),
  );

  const results: ParsedBook[] = [];
  const versionsSeen = new Set<number>();
  const newerVersionsSeen = new Set<number>();
  let unreadable = 0;
  // Tracks the silent-zero-import case for configs newer than we've verified:
  // did ANY book at a newer schemaVersion yield a readable annotation? If one
  // did, the read path still works on the new format and we stay quiet (a
  // benign version bump, as v2->v3 was). Only when every newer-version book
  // reads as empty do we warn - that is the format-actually-moved case the
  // shape-based tripwire below cannot see (no annotations left to inspect).
  let newerVersionReadable = 0;
  const notDownloaded: string[] = [];
  const readElsewhere: string[] = [];

  for (const { book, config } of pairs) {
    if (book.deletedAt == null) {
      if (config === null) notDownloaded.push(book.title);
      else if (readSinceOpenedHere(book.progress, config.progress)) {
        readElsewhere.push(book.title);
      }
    }
    const schemaVersion = config?.schemaVersion;
    if (typeof schemaVersion === "number") {
      versionsSeen.add(schemaVersion);
      if (schemaVersion > KNOWN_SCHEMA_VERSION) {
        newerVersionsSeen.add(schemaVersion);
      }
    }
    const live = (config?.booknotes ?? []).filter(
      (a): a is ReadestAnnotation => a.deletedAt == null,
    );
    // Readest sometimes writes a booknote with no bookHash, which leaves it
    // without a Readest link. The config sits in the folder named after the
    // book's hash, so that hash is the right one to fill in.
    for (const a of live) {
      if (!a.bookHash) a.bookHash = book.hash;
    }
    // Drop highlights we can't render (no text, no note) rather than emit
    // blank entries; their presence is what raises the format-change warning.
    let annotations = live.filter((a) => !isUnrenderable(a));
    unreadable += live.length - annotations.length;
    if (typeof schemaVersion === "number" && schemaVersion > KNOWN_SCHEMA_VERSION) {
      newerVersionReadable += annotations.length;
    }
    if (filter) annotations = annotations.filter(filter);
    if (onlyWithAnnotations && annotations.length === 0) continue;
    if (annotations.length > 0) {
      // Chapter titles come from the TOC cache Readest writes on book open;
      // books never opened by a cache-aware Readest have none, and the field
      // simply stays unset (chapter grouping degrades to no headings).
      const chapters = await readNavChapters(booksDir, book.hash);
      if (chapters) {
        for (const a of annotations) {
          if (!a.cfi) continue;
          const chapter = chapterForCfi(chapters, a.cfi);
          if (chapter !== null) a.chapter = chapter;
        }
      } else if (loadPdf && book.format.toUpperCase() === "PDF") {
        // Readest writes no nav.json for PDFs; read the file's outline instead.
        const pdfChapters = await readPdfChapters(booksDir, book.hash, loadPdf);
        if (pdfChapters) {
          for (const a of annotations) {
            if (!a.page) continue;
            const chapter = chapterForPage(pdfChapters, a.page);
            if (chapter !== null) a.chapter = chapter;
          }
        }
      }
    }
    annotations.sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
    results.push({ book, annotations });
  }

  onLocalStatus?.({ notDownloaded, readElsewhere });

  if (versionsSeen.size > 0) {
    console.debug(
      `[readest-highlights] Readest config schemaVersion(s) seen: ${[...versionsSeen].sort((a, b) => a - b).join(", ")}`,
    );
  }

  if (newerVersionsSeen.size > 0 && newerVersionReadable === 0) {
    const newerVersions = [...newerVersionsSeen].sort((a, b) => a - b);
    console.debug(
      `[readest-highlights] Readest config schemaVersion ${newerVersions.join(", ")} is newer than this plugin supports (${KNOWN_SCHEMA_VERSION}) and no highlights could be read from it; the booknote format may have changed. Update the plugin if highlights are missing.`,
    );
    onNewerSchemaVersion?.(newerVersions);
  }

  if (unreadable > 0) {
    console.debug(
      `[readest-highlights] ${unreadable} Readest highlight(s) had no text or note; the booknote format may have changed. Update the plugin if highlights are missing.`,
    );
    onUnreadableHighlights?.(unreadable);
  }

  return results;
}
