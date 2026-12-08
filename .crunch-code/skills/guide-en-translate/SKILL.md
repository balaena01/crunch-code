---
name: guide-en-translate
description: Brings the English manual docs/en/guide in line with the Japanese docs/guide. Use it after changing docs/guide, or when you write the English file for a guide page that has none yet. scripts/guide-sync.mjs finds which files are out of date (git dates and body hashes), looks up Japanese screen words in English from web/js/locales and docs/en/glossary.md, and checks links and #anchors. Use it so you do not write the lookup, link-check and hash scripts again each time.
metadata:
  crunch-icon: "📜"
---

# docs/guide → docs/en/guide

Run every command from the repository root (`<skill>` is this skill's folder, `.crunch-code/skills/guide-en-translate`). The script only reads files. It writes nothing except the `--save` file you name.
The translation rules are in `docs/en/glossary.md` ("How to write"). Read them first.

## Steps

1. Find what needs work:
   ```sh
   node <skill>/scripts/guide-sync.mjs status
   ```
   - `NO ENGLISH FILE`: the English file does not exist yet.
   - `JA NEWER`: the Japanese file was committed after the English one. Read `git log -p -- docs/guide/<file>.md` from the English file's commit on.
   - `uncommitted`: git dates cannot tell. Use the hashes (step 2).
2. Before you translate, save the Japanese hashes to the scratch folder (not in the repository):
   ```sh
   node <skill>/scripts/guide-sync.mjs hash --save <scratch>/ja-hash.txt
   ```
   The hash covers the body only. The first language-link line (`[English](...)` / `[日本語](...)`) is left out.
3. Look up every screen word in the Japanese text before you write its English:
   ```sh
   node <skill>/scripts/guide-sync.mjs terms サーバーを再起動 次に回す
   node <skill>/scripts/guide-sync.mjs terms --file <scratch>/words.txt   # one word per line, # = comment
   node <skill>/scripts/guide-sync.mjs keys restart. opt.data            # all ja/en for key prefixes
   ```
   - Use the `en` text exactly as the app shows it.
   - A `glossary:` row is the agreed word. It wins over your own wording.
   - A screen word that is in neither place: choose the word, then add a row to `docs/en/glossary.md`.
4. Write or fix `docs/en/guide/<file>.md` with your file editing tool. Keep the same sections, tables, pictures and links as the Japanese file. Follow the rules in `docs/en/glossary.md`. A new English file also needs:
   - its first line `[日本語](../../guide/<file>.md)`,
   - the Japanese file's first line `[English](../en/guide/<file>.md)`,
   - its row in `docs/en/guide/README.md`,
   - the other English files that link to `../../guide/<file>.md ... (Japanese)` changed to the English file.
5. Check the links and anchors:
   ```sh
   node <skill>/scripts/guide-sync.mjs links
   ```
   It exits with 1 and prints `MISSING FILE` / `MISSING ANCHOR` lines. An anchor must match the English heading of the target (GitHub style: lower case, punctuation removed, spaces → `-`).
6. Check that the Japanese side did not change while you worked (another session may edit the same folder):
   ```sh
   node <skill>/scripts/guide-sync.mjs hash --check <scratch>/ja-hash.txt
   ```
   `CHANGED` means: read the new Japanese text and fix the English file again.

## Do not

- Do not put words.txt, ja-hash.txt or other temporary files in the repository. Use the scratch folder.
- Do not change `web/js/locales/` to fit the guide. When the screen word itself is wrong, tell the user.
- Do not translate the developer documents (`docs/architecture.md`, `docs/testing.md` …). They stay Japanese.
- Do not commit unless the user asks. Stage the files one by one (no `git add -A`).
