import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncVault } from "../src/cli";
import { DEFAULT_SETTINGS } from "../src/settings";

async function tempDir(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "readest-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const annotation = (text: string) => ({
  type: "annotation",
  text,
  style: "highlight",
  color: "yellow",
  note: "",
  createdAt: 0,
  updatedAt: 0,
  deletedAt: null,
});

async function setup(t: TestContext, texts: string[]) {
  const books = await tempDir(t);
  const vault = await tempDir(t);
  await writeFile(
    join(books, "library.json"),
    JSON.stringify([{ hash: "h1", format: "EPUB", title: "Tea", createdAt: 0 }]),
  );
  await mkdir(join(books, "h1"));
  const writeConfig = (ts: string[]) =>
    writeFile(
      join(books, "h1", "config.json"),
      JSON.stringify({ booknotes: ts.map(annotation) }),
    );
  await writeConfig(texts);
  return { books, vault, writeConfig };
}

void test("creates, leaves unchanged, then updates by readest-hash", async (t) => {
  const { books, vault, writeConfig } = await setup(t, ["first"]);
  const settings = { ...DEFAULT_SETTINGS };

  let r = await syncVault(vault, settings, { booksDir: books });
  assert.deepEqual(r.counts, { created: 1, updated: 0, unchanged: 0 });
  const [name] = await readdir(join(vault, "Readest"));
  assert.ok(name);
  const path = join(vault, "Readest", name);
  assert.match(await readFile(path, "utf-8"), /readest-hash: "?h1/);

  r = await syncVault(vault, settings, { booksDir: books });
  assert.deepEqual(r.counts, { created: 0, updated: 0, unchanged: 1 });

  // A renamed note is still found through its frontmatter hash.
  const renamed = join(vault, "Readest", "Renamed.md");
  await writeFile(renamed, await readFile(path, "utf-8"));
  await rm(path);
  await writeConfig(["first", "second"]);
  r = await syncVault(vault, settings, { booksDir: books });
  assert.deepEqual(r.counts, { created: 0, updated: 1, unchanged: 0 });
  assert.match(await readFile(renamed, "utf-8"), /second/);
  assert.deepEqual(await readdir(join(vault, "Readest")), ["Renamed.md"]);
});

void test("dry run writes nothing", async (t) => {
  const { books, vault } = await setup(t, ["first"]);
  const r = await syncVault(vault, { ...DEFAULT_SETTINGS }, { booksDir: books, dryRun: true });
  assert.equal(r.counts.created, 1);
  await assert.rejects(readdir(join(vault, "Readest")));
});
