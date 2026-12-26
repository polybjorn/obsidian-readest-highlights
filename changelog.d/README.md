# Changelog entries

One file per change users will notice: `<name>.<category>.md`, for example `comment-order.fixed.md`. The name is the issue number or a few words, and the category is `added`, `changed`, `deprecated`, `removed`, `fixed` or `security`. The content is the entry text; for several entries in one file, start each with `- `.

`node scripts/changelog.ts release X.Y.Z` moves the entries into `CHANGELOG.md` and deletes the files.
