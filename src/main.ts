import {
  App,
  FuzzySuggestModal,
  MarkdownView,
  Notice,
  Plugin,
  TFile,
  TFolder,
  apiVersion,
  loadPdfJs,
  normalizePath,
} from "obsidian";
import { homedir, release } from "os";
import { syncCover } from "./covers";
import { buildDebugInfo, type LibraryCounts } from "./debug-info";
import {
  loadBooksWithAnnotations,
  notDownloadedMessage,
  readElsewhereMessage,
  type LocalStatus,
} from "./readest";
import { buildAnnotationFilter } from "./filters";
import {
  applyTemplate,
  bookFilename,
  optionsFromSettings,
  renderBookNote,
  renderHighlightsBody,
  replaceHighlightsSection,
  upsertAppendedSection,
} from "./renderer";
import {
  DEFAULT_SETTINGS,
  ReadestSettings,
  ReadestSettingTab,
  pathIsListed,
  resolveBooksDir,
} from "./settings";
import type { ParsedBook } from "./types";

type SyncResult = { action: "created" | "updated" | "unchanged"; path: string };

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export default class ReadestHighlightsPlugin extends Plugin {
  declare settings: ReadestSettings;
  private syncing = false;
  private settingTab: ReadestSettingTab | null = null;
  private autoSyncIntervalId: number | null = null;
  // A quiet (auto) sync must not re-announce the same persistent failure
  // every interval tick; these remember what was already reported.
  private lastQuietRunError: string | null = null;
  private lastQuietFailedBooks = "";
  private lastNotDownloaded = new Set<string>();

  async onload() {
    await this.loadSettings();

    this.addCommand({
      id: "sync-all-books",
      name: "Sync all books to folder",
      callback: () => this.syncAll(),
    });

    this.addCommand({
      id: "sync-one-book",
      name: "Sync one book to folder...",
      callback: () => this.syncSingle(),
    });

    this.addCommand({
      id: "append-one-book",
      name: "Append one book to current note...",
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view || !view.file) return false;
        if (!checking) void this.openAppendPicker(view.file);
        return true;
      },
    });

    this.addCommand({
      id: "copy-debug-info",
      name: "Copy debug info",
      callback: () => this.copyDebugInfo(),
    });

    this.addRibbonIcon("book-open", "Sync all books to folder", () => {
      void this.syncAll();
    });

    this.settingTab = new ReadestSettingTab(this.app, this);
    this.addSettingTab(this.settingTab);

    if (this.settings.autoSyncOnStartup) {
      // The hash index that re-finds renamed notes reads frontmatter from
      // metadataCache, which is still indexing at layout-ready time on a cold
      // start. Syncing before it resolves would miss renamed notes and create
      // duplicates, so wait for the cache's initial "resolved". When the
      // plugin is (re)enabled mid-session the layout is already ready, the
      // cache is warm, and "resolved" may not fire again until a file changes
      // - sync immediately in that case.
      if (this.app.workspace.layoutReady) {
        void this.syncAll({ quiet: true });
      } else {
        const ref = this.app.metadataCache.on("resolved", () => {
          this.app.metadataCache.offref(ref);
          void this.syncAll({ quiet: true });
        });
        this.registerEvent(ref);
      }
    }
    this.applyAutoSyncInterval();
  }

  // (Re)arms the periodic auto-sync from settings. Called on load and whenever
  // the interval setting changes; clears any previously armed timer first.
  applyAutoSyncInterval() {
    if (this.autoSyncIntervalId !== null) {
      window.clearInterval(this.autoSyncIntervalId);
      this.autoSyncIntervalId = null;
    }
    const minutes = this.settings.autoSyncIntervalMinutes;
    if (minutes <= 0) return;
    this.autoSyncIntervalId = this.registerInterval(
      window.setInterval(
        () => void this.syncAll({ quiet: true }),
        minutes * 60 * 1000,
      ),
    );
  }

  // Obsidian Sync can replace data.json while the plugin runs; without a
  // reload the settings in memory win, and the next save overwrites them.
  async onExternalSettingsChange() {
    await this.loadSettings();
    this.applyAutoSyncInterval();
    this.settingTab?.update();
  }

  async loadSettings() {
    const saved = ((await this.loadData()) ?? {}) as Partial<ReadestSettings>;
    // A copy, so editing a setting the saved data lacks (Add path on a fresh
    // install) never changes the defaults a later reload starts from.
    this.settings = Object.assign(structuredClone(DEFAULT_SETTINGS), saved);
    // The "marked" filter (any styled annotation, i.e. everything but bookmarks)
    // was removed; "all" is the closest surviving behavior.
    if ((this.settings.annotationFilter as string) === "marked") {
      this.settings.annotationFilter = "all";
    }
    // Series was an include-toggle before becoming an off/plain/wikilink
    // dropdown (like Author); an explicit "don't include" must survive.
    const legacy = saved as { includeSeries?: boolean };
    if (legacy.includeSeries === false) {
      this.settings.seriesFormat = "off";
    }
    // The Separator dropdown carried grouping values (pageHeading since 1.1,
    // chapterHeading in 1.6.0) before grouping became its own setting. Blank
    // is what those modes rendered within groups, so output stays identical.
    const sep = this.settings.highlightSeparator as string;
    if (sep === "pageHeading" || sep === "chapterHeading") {
      this.settings.highlightGrouping = sep === "pageHeading" ? "page" : "chapter";
      this.settings.highlightSeparator = "blank";
    }
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  // quiet mode (auto-sync) skips the progress notice and only reports when
  // something actually changed or failed, so background runs stay silent.
  async syncAll({ quiet = false }: { quiet?: boolean } = {}) {
    if (this.syncing) {
      if (!quiet) new Notice("Readest: sync already running.");
      return;
    }
    this.syncing = true;
    const notice = quiet ? null : new Notice("Readest: syncing...", 0);
    try {
      const { booksDir, books, localStatus } = await this.loadBooks();
      await this.ensureOutputFolders();
      await this.layoutReady();
      const { index: hashIndex, duplicateHashes } = this.buildHashIndex();
      this.warnIfDuplicateHashes(duplicateHashes);
      const usedPaths = new Set<string>();

      let created = 0;
      let updated = 0;
      const failedBooks: string[] = [];

      for (const parsed of books) {
        try {
          const result = await this.writeBookNote(
            parsed,
            booksDir,
            hashIndex,
            usedPaths,
          );
          if (result.action === "created") created++;
          else if (result.action === "updated") updated++;
        } catch (e) {
          // One bad book must not drop the rest of the batch.
          failedBooks.push(parsed.book.title);
          console.error(
            `Readest: failed to write "${parsed.book.title}"`,
            e,
          );
        }
      }

      const failed = failedBooks.length;
      // A book that keeps failing would otherwise surface a notice on every
      // quiet run; only report failures when the failing set changes.
      const failedSig = [...failedBooks].sort().join("\n");
      const failuresChanged = failedSig !== this.lastQuietFailedBooks;
      this.lastQuietFailedBooks = failedSig;
      this.lastQuietRunError = null;

      notice?.hide();
      if (
        !quiet ||
        created > 0 ||
        updated > 0 ||
        (failed > 0 && failuresChanged)
      ) {
        new Notice(
          `Readest: ${created} created, ${updated} updated` +
            (failed > 0 ? `, ${failed} failed` : "") +
            ` (${books.length} books)`,
        );
      }
      this.reportLocalStatus(localStatus, quiet);
    } catch (e) {
      notice?.hide();
      console.error("Readest sync failed", e);
      const msg = errorMessage(e);
      if (!quiet || msg !== this.lastQuietRunError) {
        new Notice(`Readest sync failed: ${msg}`);
      }
      this.lastQuietRunError = msg;
    } finally {
      this.syncing = false;
    }
  }

  async syncSingle() {
    if (this.syncing) {
      new Notice("Readest: sync already running.");
      return;
    }
    try {
      const { booksDir, books } = await this.loadBooks();
      if (books.length === 0) {
        new Notice("Readest: no books with highlights found.");
        return;
      }
      new BookPickerModal(
        this.app,
        books,
        "Pick a book to sync...",
        (picked) => {
          void (async () => {
            if (this.syncing) {
              new Notice("Readest: sync already running.");
              return;
            }
            this.syncing = true;
            try {
              await this.ensureOutputFolders();
              await this.layoutReady();
              const { index, duplicateHashes } = this.buildHashIndex();
              this.warnIfDuplicateHashes(duplicateHashes);
              const result = await this.writeBookNote(
                picked,
                booksDir,
                index,
                new Set<string>(),
              );
              new Notice(
                `Readest: ${result.action} "${picked.book.title}" (${picked.annotations.length} highlights)`,
              );
            } catch (e) {
              console.error("Readest single sync failed", e);
              new Notice(`Readest: ${errorMessage(e)}`);
            } finally {
              this.syncing = false;
            }
          })();
        },
      ).open();
    } catch (e) {
      console.error("Readest picker failed", e);
      new Notice(`Readest: ${errorMessage(e)}`);
    }
  }

  async openAppendPicker(targetFile: TFile) {
    try {
      const { books } = await this.loadBooks();
      if (books.length === 0) {
        new Notice("Readest: no books with highlights found.");
        return;
      }
      new BookPickerModal(
        this.app,
        books,
        "Pick a book to append highlights from...",
        (picked) => {
          void this.appendHighlights(targetFile, picked);
        },
      ).open();
    } catch (e) {
      console.error("Readest picker failed", e);
      new Notice(`Readest: ${errorMessage(e)}`);
    }
  }

  async appendHighlights(file: TFile, parsed: ParsedBook) {
    try {
      const opts = optionsFromSettings(this.settings);
      await this.app.vault.process(file, (current) => {
        if (this.settings.syncHeadingLevel === 0) {
          const body = renderHighlightsBody(parsed.annotations, opts);
          return current.trimEnd() + `\n\n${body}\n`;
        }
        const heading =
          applyTemplate(this.settings.appendHeadingTemplate, parsed.book) ||
          "Highlights";
        return upsertAppendedSection(current, heading, parsed.annotations, opts);
      });
      new Notice(
        `Readest: appended ${parsed.annotations.length} highlights from "${parsed.book.title}"`,
      );
    } catch (e) {
      console.error("Readest append failed", e);
      new Notice(`Readest append failed: ${errorMessage(e)}`);
    }
  }

  // A quiet run repeats the not-downloaded notice only when a book joins the
  // list, so an auto-sync interval doesn't nag about the same books. "Read
  // elsewhere" can't tell new highlights from mere reading, so it waits for a
  // manual sync, when the user is looking.
  private reportLocalStatus(status: LocalStatus, quiet: boolean) {
    const { notDownloaded, readElsewhere } = status;
    const hasNew = notDownloaded.some((t) => !this.lastNotDownloaded.has(t));
    this.lastNotDownloaded = new Set(notDownloaded);
    if (notDownloaded.length > 0 && (!quiet || hasNew)) {
      new Notice(notDownloadedMessage(notDownloaded), 15000);
    }
    if (readElsewhere.length > 0 && !quiet) {
      new Notice(readElsewhereMessage(readElsewhere), 15000);
    }
  }

  async copyDebugInfo() {
    let library: LibraryCounts | string;
    try {
      const dir = await resolveBooksDir(this.settings);
      let status: LocalStatus = { notDownloaded: [], readElsewhere: [] };
      const books = await loadBooksWithAnnotations(dir, {
        onlyWithAnnotations: false,
        onLocalStatus: (s) => {
          status = s;
        },
      });
      library = {
        books: books.length,
        withHighlights: books.filter((b) => b.annotations.length > 0).length,
        notDownloaded: status.notDownloaded.length,
        readElsewhere: status.readElsewhere.length,
      };
    } catch (e) {
      library = errorMessage(e);
    }
    const text = buildDebugInfo({
      pluginVersion: this.manifest.version,
      obsidianVersion: apiVersion,
      platform: `${process.platform} ${release()}`,
      home: homedir(),
      settings: this.settings,
      defaults: DEFAULT_SETTINGS,
      library,
    });
    try {
      await navigator.clipboard.writeText(text);
      new Notice("Readest: debug info copied. Paste it into your issue.");
    } catch (e) {
      console.error("Readest: could not copy debug info", e);
      new Notice(`Readest: could not copy debug info: ${errorMessage(e)}`);
    }
  }

  private async loadBooks(): Promise<{
    booksDir: string;
    books: ParsedBook[];
    localStatus: LocalStatus;
  }> {
    let localStatus: LocalStatus = { notDownloaded: [], readElsewhere: [] };
    const filter = buildAnnotationFilter(this.settings.annotationFilter);
    const dir = await resolveBooksDir(this.settings);
    await this.rememberBooksDir(dir);
    const books = await loadBooksWithAnnotations(dir, {
      filter,
      loadPdf: loadPdfJs,
      onLocalStatus: (status) => {
        localStatus = status;
      },
      onUnreadableHighlights: (count) => {
        new Notice(
          `Readest: ${count} highlight(s) could not be read. Readest's note format may have changed - update the Readest Highlights plugin if highlights are missing.`,
          10000,
        );
      },
      onNewerSchemaVersion: (versions) => {
        new Notice(
          `Readest: config version ${versions.join(", ")} is newer than this plugin supports and no highlights could be read from it. Update the Readest Highlights plugin if you expected highlights.`,
          10000,
        );
      },
    });
    return { booksDir: dir, books, localStatus };
  }

  private async rememberBooksDir(dir: string) {
    const userPaths = this.settings.booksDirs.filter((p) => p.length > 0);
    if (userPaths.length === 0) return;
    if (pathIsListed(dir, userPaths)) return;
    // Added to the list, so this tells the user once, not on every sync.
    new Notice(
      `Readest: no library in your Source paths, so this sync used ${dir}. It has been added to Source.`,
      10000,
    );
    this.settings.booksDirs = [...userPaths, dir];
    await this.saveSettings();
    // The settings page renders a stored copy of its definitions, which a
    // change made outside the page leaves stale until update() rebuilds it.
    this.settingTab?.update();
  }

  private buildHashIndex(): {
    index: Map<string, TFile>;
    duplicateHashes: string[];
  } {
    const folderPath = normalizePath(this.settings.outputFolder);
    const index = new Map<string, TFile>();
    const duplicateHashes: string[] = [];
    const root =
      folderPath === "/"
        ? this.app.vault.getRoot()
        : this.app.vault.getFolderByPath(folderPath);
    if (!root) return { index, duplicateHashes };
    const walk = (folder: TFolder) => {
      for (const child of folder.children) {
        if (child instanceof TFolder) walk(child);
        else if (child instanceof TFile && child.extension === "md") {
          const fm = this.app.metadataCache.getFileCache(child)?.frontmatter;
          const hash: unknown = fm?.["readest-hash"];
          if (typeof hash === "string") {
            if (index.has(hash)) {
              duplicateHashes.push(hash);
            } else {
              index.set(hash, child);
            }
          }
        }
      }
    };
    walk(root);
    return { index, duplicateHashes };
  }

  private warnIfDuplicateHashes(duplicateHashes: string[]) {
    if (duplicateHashes.length === 0) return;
    console.error(
      "Readest: duplicate readest-hash values in output folder:",
      duplicateHashes,
    );
    new Notice(
      `Readest: ${duplicateHashes.length} note(s) share a book hash; sync may behave unpredictably. Check the developer console for details.`,
      8000,
    );
  }

  private async writeBookNote(
    book: ParsedBook,
    booksDir: string,
    hashIndex: Map<string, TFile>,
    usedPaths: Set<string> = new Set(),
  ): Promise<SyncResult> {
    const coverFolder = this.settings.coverFolder;
    const parsed: ParsedBook = coverFolder
      ? {
          ...book,
          cover: await syncCover(
            this.app.vault,
            booksDir,
            book.book.hash,
            normalizePath(coverFolder),
          ),
        }
      : book;
    const opts = optionsFromSettings(this.settings);
    const filename = bookFilename(parsed.book, this.settings.filenameTemplate);
    let templatedPath = normalizePath(
      `${this.settings.outputFolder}/${filename}`,
    );

    let matched: TFile | null = hashIndex.get(parsed.book.hash) ?? null;
    if (!matched) {
      const atPath = this.app.vault.getAbstractFileByPath(templatedPath);
      if (atPath instanceof TFile) {
        const otherHash: unknown = this.app.metadataCache.getFileCache(atPath)
          ?.frontmatter?.["readest-hash"];
        const isCollision =
          usedPaths.has(templatedPath) ||
          (typeof otherHash === "string" && otherHash !== parsed.book.hash);
        if (isCollision) {
          templatedPath = this.findFreePath(
            `${this.settings.outputFolder}/${filename.replace(/\.md$/, "")}`,
            parsed.book.hash.slice(0, 8),
            usedPaths,
          );
        } else {
          matched = atPath;
        }
      }
    }

    if (matched) {
      const render = (current: string) =>
        this.settings.preserveManualEdits
          ? replaceHighlightsSection(
              current,
              parsed.book,
              parsed.annotations,
              opts,
              parsed.cover,
            )
          : renderBookNote(parsed, opts);
      // Cheap pre-check so an unchanged note is not rewritten: vault.process
      // saves unconditionally, and auto-sync would otherwise touch every note
      // on every run (mtime churn that ripples into file-sync tools). The
      // cache can lag a just-modified file; process re-renders from the real
      // content, so a stale hit only costs one deferred update, never a wrong
      // write.
      const cached = await this.app.vault.cachedRead(matched);
      let changed = false;
      if (render(cached) !== cached) {
        await this.app.vault.process(matched, (current) => {
          const next = render(current);
          changed = next !== current;
          return next;
        });
      }
      usedPaths.add(matched.path);
      return {
        action: changed ? "updated" : "unchanged",
        path: matched.path,
      };
    }

    const content = renderBookNote(parsed, opts);
    let created: TFile;
    try {
      created = await this.app.vault.create(templatedPath, content);
    } catch {
      // Backstop: if the path was taken between the existence check and now
      // (collision suffix still occupied, or a concurrent write), retry once at
      // the next free path rather than aborting this book.
      const retryPath = this.findFreePath(
        normalizePath(templatedPath).replace(/\.md$/, ""),
        "",
        usedPaths,
      );
      created = await this.app.vault.create(retryPath, content);
    }
    hashIndex.set(parsed.book.hash, created);
    usedPaths.add(created.path);
    return { action: "created", path: created.path };
  }

  // Finds a vault path not already used in this run and not present on disk.
  // `base` is a full path stem (folder included, no extension). Tries
  // "base (suffix).md" first, then numbers it ("base (suffix) 2.md", ...).
  // A blank suffix yields "base.md", "base 2.md", ...
  private findFreePath(
    base: string,
    suffix: string,
    usedPaths: Set<string>,
  ): string {
    const tag = suffix ? ` (${suffix})` : "";
    for (let n = 1; n <= 10000; n++) {
      const counter = n === 1 ? "" : ` ${n}`;
      const candidate = normalizePath(`${base}${tag}${counter}.md`);
      if (
        !usedPaths.has(candidate) &&
        this.app.vault.getAbstractFileByPath(candidate) === null
      ) {
        return candidate;
      }
    }
    // Effectively unreachable; bound guards against an unexpected pathological
    // state rather than spinning forever. The per-book catch keeps the batch alive.
    throw new Error(`Could not find a free path for "${base}".`);
  }

  private layoutReady(): Promise<void> {
    return new Promise((resolve) => {
      this.app.workspace.onLayoutReady(() => resolve());
    });
  }

  private async ensureOutputFolders() {
    await this.ensureFolder(this.settings.outputFolder);
    if (this.settings.coverFolder) {
      await this.ensureFolder(this.settings.coverFolder);
    }
  }

  private async ensureFolder(path: string) {
    const normalized = normalizePath(path);
    const existing = this.app.vault.getAbstractFileByPath(normalized);
    if (!existing) {
      await this.app.vault.createFolder(normalized);
    } else if (!(existing instanceof TFolder)) {
      throw new Error(
        `Folder path "${normalized}" is a file, not a folder.`,
      );
    }
  }
}

class BookPickerModal extends FuzzySuggestModal<ParsedBook> {
  private books: ParsedBook[];
  private onPick: (book: ParsedBook) => void;

  constructor(
    app: App,
    books: ParsedBook[],
    placeholder: string,
    onPick: (book: ParsedBook) => void,
  ) {
    super(app);
    this.books = books;
    this.onPick = onPick;
    this.setPlaceholder(placeholder);
  }

  getItems(): ParsedBook[] {
    return this.books;
  }

  getItemText(item: ParsedBook): string {
    const author = item.book.author ?? "";
    const count = item.annotations.length;
    return `${item.book.title}${author ? ` - ${author}` : ""} (${count})`;
  }

  onChooseItem(item: ParsedBook): void {
    this.onPick(item);
  }
}
