# Contributing

Bug reports, fixes and focused feature PRs are welcome. The plugin has one maintainer, so open an issue before starting a larger feature.

## Development setup

```sh
git clone https://github.com/polybjorn/obsidian-readest-highlights
cd obsidian-readest-highlights
npm ci
```

## Running the plugin locally

The build writes `main.js` next to `manifest.json` and `styles.css`. Symlink the repo into a vault's plugin folder under the name `readest-highlights`, which must match `manifest.id`:

```sh
ln -s "$(pwd)" /path/to/your/vault/.obsidian/plugins/readest-highlights
```

A vault synced to other machines needs real files there, since a symlink does not sync. Name the plugin folder in a `.env` in the main checkout instead, and every build, from a worktree too, copies `main.js`, `manifest.json` and `styles.css` into it:

```sh
echo 'OBSIDIAN_PLUGIN_DIR=/path/to/your/vault/.obsidian/plugins/readest-highlights' > .env
```

Enable the plugin in Settings -> Community plugins. To load a rebuild, toggle it off and on there, or install [Hot Reload](https://github.com/pjeby/hot-reload), which reloads it whenever `main.js` changes.

With the symlink, `npm run preview` in a git worktree builds and copies the result into the main checkout, the folder Obsidian loads. `npm run build` in the main checkout switches back.

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Rebuild on every change |
| `npm run build` | Type-check, then a production build |
| `npm run preview` | Build, then copy it into the main checkout |
| `npm run lint` | ESLint with the Obsidian plugin rules |
| `npm test` | Run the tests |
| `npm run test:e2e` | Run the plugin in a sandboxed Obsidian, on the oldest release `minAppVersion` allows and on the latest. Needs Docker: it runs in a Linux container against a virtual display, so no window opens. The first run downloads both versions. `OBSIDIAN_VERSIONS="1.15.0/1.15.0"` picks others |
| `npm run test:e2e:display` | The same on this machine's own display, where the Obsidian windows show |
| `npm run test:library -- <Books folder> [data.json]` | Sync a real Readest library, mounted read-only, in the same container, with the settings in `data.json` if given. Leaves the notes, the notices and screenshots in a temp folder to look over |
| `npm run gallery` | Regenerate `docs/gallery` (or a folder given after `--`); `npm test` fails while it is out of date |
| `npm run demo-vault -- <folder>` | Write a demo vault of public-domain books for the screenshots in `docs/`; run `npm run build` first. `--readest <folder>` also writes the books as a Readest Books folder to sync from |
| `npm run record-sync` | Record `docs/sync.gif`, the README's sync GIF, from the demo vault in a separate Obsidian instance. Needs [ffmpeg](https://ffmpeg.org) and Obsidian in `/Applications` |

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/): `type: short imperative description`, where type is one of `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`, `build`, `perf`, `style` or `revert`. Messages that don't fit may be rewritten when the PR lands.

## Pull requests

- Branch from `main`, one concern per PR.
- Fill in the test plan in the PR template. A screenshot helps for UI changes.
- Add tests for new or changed behavior. Tests live in `tests/`, named after the `src/` module they cover. What only a running Obsidian shows (commands, the settings tab, CSS) goes in `tests/e2e/`.
- Update `docs/settings.md` when a setting or the output changes, and `README.md` when a command or requirement does.
- Add a file to [`changelog.d/`](changelog.d/README.md) for anything users will notice, and leave `CHANGELOG.md` alone: separate files keep open PRs from conflicting. It becomes the release notes, so write it for them. CI requires one for a `feat` or `fix` PR that changes `src/` or `styles.css`. The `no-changelog` label skips that check, for a fix to something no release has shipped yet.
- Keep the plugin working on the Obsidian version in `minAppVersion`. Feature-detect a newer API instead of raising it.
- Run `npm run test:e2e` and test in a real vault before opening the PR. CI runs the end-to-end tests too, but only against the fixture library in `tests/e2e/fixtures`.

## What must keep working

The contract is the notes a sync already wrote and the settings that wrote them, and breaking it is a major version. A change that touches one of these says in its pull request how it kept it:

- **A re-sync finds the note it wrote.** The `readest-hash` frontmatter matches a book to its note, so a change there, or to the output folder or filename template handling, writes duplicates.
- **What the user added stays.** With Preserve manual edits on, the frontmatter and everything outside the sync section survive a sync, and a comment under a highlight moves rather than being dropped.
- **Links into a note keep working.** A block ID stays the same across re-syncs, and a cover keeps its path.
- **Settings from the last release.** Each one loads with the same meaning. A setting is renamed or removed only in a major version.

## Beta releases

A tag like `1.10.0-beta.1` publishes a GitHub pre-release that only [BRAT](https://github.com/TfTHacker/obsidian42-brat) users see. Obsidian's updater reads `manifest.json` on `main` and fetches the release it names, so a beta reaches nobody else as long as `main` stays at the last stable version.

1. Tag the commit to test, on `main` or on a branch not merged yet, without bumping the version: `git tag 1.10.0-beta.1 && git push origin 1.10.0-beta.1`. Don't run `npm version`, which writes `manifest.json` and `versions.json`.
2. The release workflow sets the version in the uploaded `manifest.json` to the tag, marks the release as a pre-release, and takes the notes from the entries in `changelog.d/` at that commit. A beta gets no section of its own, and the tag fails if there are no entries.

For the stable release, `node scripts/changelog.ts release 1.10.0` moves the entries into a dated `CHANGELOG.md` section. Then release as usual.

Once the stable release is out, the release workflow deletes the GitHub releases of every beta at or below it, since BRAT moves testers to the stable version on its own. Their tags go too, on the forge and on GitHub.
