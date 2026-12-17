# Obsidian Readest Highlights

[![Obsidian plugin downloads](https://img.shields.io/badge/dynamic/json?url=https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD/community-plugin-stats.json&query=$['readest-highlights'].downloads&label=Obsidian%20plugin&color=7c3aed&logo=obsidian&logoColor=white&suffix=%20downloads)](https://community.obsidian.md/plugins/readest-highlights)

[Readest](https://readest.com) stores its library, progress, and annotations locally as JSON. This plugin reads those files and renders your highlights into your Obsidian vault, one note per book, where they can be searched and linked with the rest of your notes.

![A sync filling a book note with highlights from Readest](docs/sync.gif)

## Docs

- [Install](https://github.com/polybjorn/obsidian-readest-highlights/blob/main/docs/install.md)
- [Settings reference](https://github.com/polybjorn/obsidian-readest-highlights/blob/main/docs/settings.md)

## Commands

| Command | Action |
|---|---|
| Sync all books to folder | Creates or updates a note per book in the configured folder. |
| Sync one book to folder... | Pick a single book from a fuzzy picker. |
| Append one book to current note... | Pick a book, appends its highlights to the active note. |
| Copy debug info | Copies versions, library counts and the settings you changed, for a bug report. |

## Requirements

Desktop Obsidian 1.13 or later, with access to a Readest Books folder. Readest's built-in sync is the easiest way to collect annotations from other devices into one folder, but any setup that exposes the folder to Obsidian works. With Readest Cloud, a book's highlights from other devices reach this one only when the book is opened in Readest here; a sync names the books that still need opening.

Readest's sync downloads a book's highlights only when that book is opened, so highlights made on another device reach the plugin after the book has been opened once in Readest on the computer Obsidian runs on. Each book needs this once per batch of new highlights: open it, let Readest finish syncing, and close it again.

## What the plugin accesses

- **Readest folder, read-only.** The plugin reads `library.json`, each book's `config.json` and, if Cover folder is set, its `cover.png`, and never writes there. The folder is set in Settings, and if left empty the [platform default](https://github.com/polybjorn/obsidian-readest-highlights/blob/main/docs/settings.md#source) is used. Because this folder is outside the vault, the plugin uses Node's `fs` module to read it.
- **Vault, read and write.** On re-sync, the plugin matches books to existing notes in your output folder by their `readest-hash` frontmatter field, then creates or updates notes there. If Cover folder is set, it also copies each book's `cover.png` into that folder as an image; covers are never deleted.
- **No network.** The plugin makes no outbound requests.

## Disclaimer

Independent community plugin, not affiliated with Readest.
