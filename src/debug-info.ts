import type { ReadestSettings } from "./config";

export interface LibraryCounts {
  books: number;
  withHighlights: number;
  notDownloaded: number;
  readElsewhere: number;
}

export interface DebugInfoInput {
  pluginVersion: string;
  obsidianVersion: string;
  platform: string;
  home: string;
  settings: ReadestSettings;
  defaults: ReadestSettings;
  // The error message when the library could not be read, which is often the
  // very thing the report is for.
  library: LibraryCounts | string;
}

// The report gets pasted into a public issue, and Source paths usually start
// in the user's home folder, whose name is often theirs.
function redactHome(value: unknown, home: string): unknown {
  if (!home) return value;
  if (typeof value === "string") {
    const variants = new Set([home, home.replace(/\\/g, "/")]);
    let out = value;
    for (const v of variants) out = out.split(v).join("~");
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => redactHome(v, home));
  return value;
}

export function buildDebugInfo(input: DebugInfoInput): string {
  const { settings, defaults, home, library } = input;
  const lines = [
    `Plugin: ${input.pluginVersion}`,
    `Obsidian: ${input.obsidianVersion}`,
    `OS: ${input.platform}`,
  ];
  if (typeof library === "string") {
    lines.push(`Library: could not be read: ${String(redactHome(library, home))}`);
  } else {
    lines.push(
      `Library: ${library.books} books, ${library.withHighlights} with highlights, ` +
        `${library.notDownloaded} not downloaded on this device, ` +
        `${library.readElsewhere} read on another device since last opened here`,
    );
  }
  const changed = (Object.keys(settings) as (keyof ReadestSettings)[]).filter(
    (k) => JSON.stringify(settings[k]) !== JSON.stringify(defaults[k]),
  );
  if (changed.length === 0) {
    lines.push("Settings: all defaults");
  } else {
    lines.push("Settings changed from defaults:");
    for (const k of changed) {
      lines.push(`- ${k}: ${JSON.stringify(redactHome(settings[k], home))}`);
    }
  }
  return lines.join("\n");
}
