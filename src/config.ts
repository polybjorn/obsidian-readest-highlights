// Settings shape, defaults and Readest path lookup, kept free of the obsidian
// module so the command-line sync (src/cli.ts) can load them under plain Node.
import { access, readFile } from "fs/promises";
import { homedir } from "os";
import { isAbsolute, join, normalize, relative } from "path";
import type { AnnotationFilter } from "./filters";

export type HighlightStyle = "blockquote" | "plain" | "callout" | "bullet";
export type HighlightSeparator = "rule" | "blank" | "none";
export type HighlightGrouping = "none" | "page" | "chapter";
export type HeadingLevel = 0 | 1 | 2 | 3 | 4;
export type AuthorFormat = "off" | "plain" | "wikilink";
export type LinkFormat = "plain" | "wikilink";
export type GenreFormat = LinkFormat;
export type GenreDestination = "genre" | "tags" | "nested-tags";
export type NoteStyle = "attached" | "separated" | "callout";
export type HighlightSortOrder = "page" | "date";
export type MetadataPlacement = "below" | "inline";
export type ReadestLinkType = "off" | "web" | "app";
export type ReadestLinkPlacement = "line" | "page";
export type { AnnotationFilter };

export interface ReadestSettings {
  booksDirs: string[];
  outputFolder: string;
  coverFolder: string;
  autoSyncOnStartup: boolean;
  autoSyncIntervalMinutes: number;
  filenameTemplate: string;
  syncHeadingTemplate: string;
  syncHeadingLevel: HeadingLevel;
  appendHeadingTemplate: string;
  preserveManualEdits: boolean;
  highlightStyle: HighlightStyle;
  colorCallouts: boolean;
  highlightSeparator: HighlightSeparator;
  highlightGrouping: HighlightGrouping;
  highlightSortOrder: HighlightSortOrder;
  showPage: boolean;
  showColor: boolean;
  showHighlightCount: boolean;
  collapseHighlightLineBreaks: boolean;
  renderUnderlines: boolean;
  metadataPlacement: MetadataPlacement;
  showNotes: boolean;
  noteStyle: NoteStyle;
  highlightBlockIds: boolean;
  readestLink: ReadestLinkType;
  readestLinkPlacement: ReadestLinkPlacement;
  annotationFilter: AnnotationFilter;
  includeFrontmatter: boolean;
  frontmatterTags: string;
  authorFormat: AuthorFormat;
  includeYear: boolean;
  includeIsbn: boolean;
  seriesFormat: AuthorFormat;
  publisherFormat: AuthorFormat;
  includeLanguage: boolean;
  includeGenre: boolean;
  genreFormat: GenreFormat;
  cleanGenres: boolean;
  uninvertGenres: boolean;
  maxGenres: number;
  genreDestination: GenreDestination;
  includeReadestHash: boolean;
  extraFrontmatter: string;
}

const READEST_APP_ID = "com.bilingify.readest";
const READEST_SUBPATH = join(READEST_APP_ID, "Readest", "Books");

function defaultMacPath(): string {
  return join(homedir(), "Library", "Application Support", READEST_SUBPATH);
}

function defaultWindowsPath(): string {
  const appData = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
  return join(appData, READEST_SUBPATH);
}

function defaultLinuxPath(): string {
  const xdg = process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share");
  return join(xdg, READEST_SUBPATH);
}

export function defaultActivePath(): string {
  switch (process.platform) {
    case "darwin":
      return defaultMacPath();
    case "win32":
      return defaultWindowsPath();
    default:
      return defaultLinuxPath();
  }
}

// Tauri's app config directory for Readest, where it keeps settings.json.
function readestConfigDir(): string {
  switch (process.platform) {
    case "darwin":
      return join(homedir(), "Library", "Application Support", READEST_APP_ID);
    case "win32":
      return join(
        process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"),
        READEST_APP_ID,
      );
    default:
      return join(
        process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"),
        READEST_APP_ID,
      );
  }
}

// Readest's settings.json stays in its config directory when the data location
// is moved, and records where the books folder went. Any failure returns null
// so a missing or changed settings file falls through to the default path.
export async function readestRecordedBooksDir(
  configDir: string = readestConfigDir(),
): Promise<string | null> {
  try {
    const raw = await readFile(join(configDir, "settings.json"), "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const dir = (parsed as { localBooksDir?: unknown }).localBooksDir;
    return typeof dir === "string" && dir.length > 0 ? normalize(dir) : null;
  } catch {
    return null;
  }
}

async function pathHasLibrary(p: string): Promise<boolean> {
  try {
    await access(join(p, "library.json"));
    return true;
  } catch {
    return false;
  }
}

// Readest's data folder holds its library in Readest/Books, and a folder picked
// by hand may stop one level short of it, so a listed path need not be exact.
const LIBRARY_SUBFOLDERS = ["", "Books", join("Readest", "Books")];

export async function findLibraryUnder(p: string): Promise<string | null> {
  for (const sub of LIBRARY_SUBFOLDERS) {
    const dir = sub ? join(p, sub) : p;
    if (await pathHasLibrary(dir)) return dir;
  }
  return null;
}

// True when `dir` is one of the listed paths or a folder inside one.
export function pathIsListed(dir: string, listed: string[]): boolean {
  return listed.some((p) => {
    const rel = relative(p, dir);
    return !rel.startsWith("..") && !isAbsolute(rel);
  });
}

export async function resolveBooksDir(
  s: ReadestSettings,
  recorded: Promise<string | null> = readestRecordedBooksDir(),
): Promise<string> {
  const userPaths = s.booksDirs.filter((p) => p.length > 0);
  const fallbacks = [await recorded, defaultActivePath()].filter(
    (p): p is string => p !== null,
  );
  const candidates = [...new Set([...userPaths, ...fallbacks])];

  for (const path of userPaths) {
    const found = await findLibraryUnder(path);
    if (found) return found;
  }
  for (const candidate of fallbacks) {
    if (await pathHasLibrary(candidate)) return candidate;
  }
  throw new Error(
    `No Readest library.json found. Checked: ${candidates.join(", ")}. Add the folder that contains library.json under Source in the plugin settings.`,
  );
}

// Keeps a folder setting a safe vault-relative path: strips leading slashes
// (which would mean the vault root) and any "." / ".." segments (which could
// escape the vault). May return empty.
export function sanitizeVaultFolder(raw: string): string {
  return raw
    .trim()
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s !== "" && s !== "." && s !== "..")
    .join("/");
}

// The output folder can't be empty: that falls back to the default folder.
export function sanitizeOutputFolder(raw: string): string {
  return sanitizeVaultFolder(raw) || DEFAULT_SETTINGS.outputFolder;
}

export const DEFAULT_SETTINGS: ReadestSettings = {
  booksDirs: [],
  outputFolder: "Readest",
  // Empty turns cover copying off, so an upgrade writes no new files.
  coverFolder: "",
  autoSyncOnStartup: false,
  autoSyncIntervalMinutes: 0,
  filenameTemplate: "{title} ({year})",
  syncHeadingTemplate: "Highlights",
  syncHeadingLevel: 2,
  appendHeadingTemplate: "{title} by {author}",
  preserveManualEdits: true,
  highlightStyle: "bullet",
  colorCallouts: false,
  highlightSeparator: "blank",
  highlightGrouping: "none",
  highlightSortOrder: "page",
  showPage: true,
  showColor: false,
  showHighlightCount: false,
  collapseHighlightLineBreaks: false,
  renderUnderlines: true,
  metadataPlacement: "below",
  showNotes: true,
  noteStyle: "attached",
  highlightBlockIds: false,
  readestLink: "off",
  readestLinkPlacement: "line",
  annotationFilter: "all",
  includeFrontmatter: true,
  frontmatterTags: "book",
  authorFormat: "wikilink",
  includeYear: true,
  includeIsbn: true,
  seriesFormat: "plain",
  // New fields default off so notes created after an upgrade keep the same
  // frontmatter shape unless the user opts in.
  publisherFormat: "off",
  includeLanguage: false,
  includeGenre: true,
  genreFormat: "plain",
  cleanGenres: true,
  uninvertGenres: false,
  maxGenres: 0,
  genreDestination: "genre",
  includeReadestHash: true,
  extraFrontmatter: "",
};
