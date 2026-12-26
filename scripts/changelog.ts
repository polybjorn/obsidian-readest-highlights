import { execFileSync } from "child_process";
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { fileURLToPath } from "url";

const DIR = "changelog.d";
const CATEGORIES = ["added", "changed", "deprecated", "removed", "fixed", "security"];

export interface EntryFile {
  name: string;
  text: string;
}

export function readEntryFiles(dir = DIR): EntryFile[] {
  return readdirSync(dir)
    .filter((name) => name !== "README.md" && !name.startsWith("."))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .map((name) => ({ name, text: readFileSync(`${dir}/${name}`, "utf8") }));
}

/** A file that starts with "- " is already a list; any other text is one entry. */
function toList(text: string): string {
  const body = text.trim();
  return body.startsWith("- ") ? body : `- ${body.replace(/\n(?=[^\n])/g, "\n  ")}`;
}

/** The entry files as one section body, each category heading once. Throws on a bad file. */
export function unreleased(files: EntryFile[]): string {
  const lists = new Map<string, string[]>();
  for (const { name, text } of files) {
    const category = /^[^.]+\.([a-z]+)\.md$/.exec(name)?.[1] ?? "";
    if (!CATEGORIES.includes(category)) {
      throw new Error(`${DIR}/${name}: expected <name>.<category>.md, with a category of ${CATEGORIES.join(", ")}`);
    }
    if (!text.trim()) throw new Error(`${DIR}/${name}: empty`);
    lists.set(category, [...(lists.get(category) ?? []), toList(text)]);
  }
  return CATEGORIES.filter((category) => lists.has(category))
    .map((category) => `### ${category.charAt(0).toUpperCase()}${category.slice(1)}\n\n${lists.get(category)?.join("\n")}`)
    .join("\n\n");
}

function section(changelog: string, name: string): string {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`## [${name}]`));
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^## \[|^\[.*\]:/.test(line));
  return rest.slice(0, end === -1 ? undefined : end).join("\n").trim();
}

/** A beta has no section of its own, so its notes are the entry files at its commit. */
export function releaseNotes(changelog: string, tag: string, files: EntryFile[]): string {
  return tag.includes("-") ? unreleased(files) : section(changelog, tag);
}

/** The changelog with the entry files as a new section above the newest one. */
export function addRelease(changelog: string, version: string, date: string, files: EntryFile[]): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${version} is not X.Y.Z`);
  if (changelog.includes(`## [${version}]`)) throw new Error(`CHANGELOG.md already has ${version}`);
  if (changelog.includes("## [Unreleased]")) throw new Error(`Move the [Unreleased] entries in CHANGELOG.md to ${DIR}/`);
  if (files.length === 0) throw new Error(`No entries in ${DIR}/`);
  const at = changelog.search(/^## \[/m);
  if (at === -1) throw new Error("CHANGELOG.md has no release to add this one above");
  return `${changelog.slice(0, at)}## [${version}] - ${date}\n\n${unreleased(files)}\n\n${changelog.slice(at)}`;
}

/** Whether a PR changes what users get without adding a changelog entry. */
export function lacksEntry(title: string, labels: string[], files: string[]): boolean {
  if (labels.includes("no-changelog") || !/^(feat|fix)(\(.*\))?!?:/.test(title)) return false;
  return (
    files.some((file) => file.startsWith("src/") || file === "styles.css") &&
    !files.some((file) => file.startsWith(`${DIR}/`) && file !== `${DIR}/README.md`)
  );
}

function printNotes(tag: string): void {
  const notes = releaseNotes(readFileSync("CHANGELOG.md", "utf8"), tag, readEntryFiles());
  if (!notes) throw new Error(`${tag.includes("-") ? `${DIR}/` : "CHANGELOG.md"} has no notes for ${tag}`);
  console.log(notes);
}

function release(version: string): void {
  const files = readEntryFiles();
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
  writeFileSync("CHANGELOG.md", addRelease(readFileSync("CHANGELOG.md", "utf8"), version, date, files));
  for (const { name } of files) unlinkSync(`${DIR}/${name}`);
}

function checkPr(): void {
  const { pull_request: pr } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8")) as {
    pull_request: { title: string; labels: { name: string }[]; base: { ref: string } };
  };
  const diff = execFileSync("git", ["diff", "--name-only", `origin/${pr.base.ref}...HEAD`], { encoding: "utf8" });
  // The diff also names deleted files, and deleting an entry is not adding one
  const files = diff.trim().split("\n").filter((file) => !file.startsWith(`${DIR}/`) || existsSync(file));
  if (lacksEntry(pr.title, pr.labels.map((label) => label.name), files)) {
    throw new Error(`Add an entry file to ${DIR}/, or the no-changelog label if users never got what this changes`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, arg] = process.argv.slice(2);
  try {
    if (command === "notes" && arg) printNotes(arg);
    else if (command === "release" && arg) release(arg);
    else if (command === "check-pr") checkPr();
    else throw new Error("Usage: changelog.ts notes <tag> | release <version> | check-pr");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
