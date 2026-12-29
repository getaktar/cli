# Changelog

All notable changes to the Aktar CLI are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.14.1] - 2026-12-29

### Changed

- `aktar upload` with several files uploads three at a time, so a batch
  finishes much sooner. The links are still printed in the order you gave.

## [0.14.0] - 2026-12-27

### Added

- `aktar upload --page` also makes the upload's share page and prints the
  page's link; the MCP server's `upload_file` takes `sharePage`. With Aktar
  for Mac 0.38.0 / Windows and Linux 0.32.0 and later, an HTML file (a
  report from an AI agent, say) is shown on its share page as the page it
  is, in a sandbox, instead of as its source.

## [0.13.1] - 2026-12-18

### Changed

- In a terminal, `aktar upload` starts with a line saying what goes where
  (the file and its size, or the number of files and their total, and the
  destination), shows a progress bar instead of a percentage, and marks a
  failed file with `!` and its reason. `aktar replace` shows the same bar.
  Scripts, pipes, `--json` and `NO_COLOR` get plain output as before, and
  the links still go to stdout alone.
- `aktar mcp` run by hand in a terminal says it's ready, on which port it
  reaches Aktar and which tools it offers. Agents read it through pipes and
  don't see this.

## [0.13.0] - 2026-12-18

### Added

- Aktar Edge (an optional Worker in your own Cloudflare account, set up from
  the app): `aktar destinations` marks destinations that have it,
  `aktar views <upload>` prints the views and downloads it counted, and the
  MCP server has a read-only `get_views` tool.
- Download limits with Aktar Edge: `aktar upload --downloads <n>` makes a
  link that stops after 1 to 100 downloads (the file is deleted with the
  last one), `aktar link <upload> --downloads <n>` makes such a link to a
  file already uploaded, and the MCP server's `upload_file` takes
  `downloads`.
- Private links longer than 7 days with Aktar Edge: `aktar link <upload>
  --expires 30d|1y|<YYYY-MM-DD>` (shorter ones are presigned as before), and
  `--max-link-minutes` for the MCP server goes up to a year, longer than 7
  days only on destinations with Edge.
- Share page comments and reactions with Aktar Edge: `aktar comments
  <upload>` prints whether they're on, the reaction counts and the
  comments, `--on` and `--off` turn them on and off and `--delete
  <comment-id>` deletes a comment. The MCP server has `get_comments`,
  `set_comments` and `delete_comment` (only with `--allow-delete`).

## [0.12.0] - 2026-12-11

### Added

- `aktar capture` (a screenshot of a display or a window, saved as a PNG
  or uploaded with `--upload`), `aktar record start` / `stop` / `status`,
  `aktar ocr <image>`, `aktar gallery <upload>...`, `aktar page <upload>`,
  `aktar request` and `aktar stats`, for Aktar for Mac 0.30.0 and desktop
  0.24.0. Older apps answer that they need updating
- MCP tools `capture_screenshot`, `start_recording`, `stop_recording`,
  `get_recording`, `read_text`, `create_gallery`, `create_share_page`,
  `create_file_request` and `get_stats`. The screen tools say plainly that
  they capture the screen, and `--read-only` leaves them out
- `aktar check [destination]` and the read-only MCP tool `check_bucket`:
  Check Bucket of an S3 destination (public access, CORS, lifecycle
  rules, versioning, r2.dev, egress, encryption, Object Lock) through the
  app's `GET /v1/destinations/{id}/check`. `aktar check` exits 1 when a
  check finds a problem. Other kinds of storage are refused before asking
  the app
- `aktar gif <upload>` and the MCP tool `convert_to_gif`: a video upload
  made into a GIF and uploaded (`POST /v1/uploads/{id}/gif`)

## [0.11.0] - 2026-12-09

### Added

- `aktar tokens` lists Aktar's API tokens (name, access, last used, the
  first 8 characters of the id; `--json` for all of it) and marks the one
  the CLI uses. Apps with a single token answer that they can't list tokens
- The check that the app is Aktar (`/v1/hello`) sends the token's id as
  `client=`, so apps with a token per client prove themselves with the
  CLI's own token (and so do the MCP server and the Alfred workflow, which
  run through the CLI). Older apps ignore it

## [0.10.0] - 2026-12-07

### Added

- Custom uploader destinations (kind `http`, provider `customHTTP`), the
  ShareX-style HTTP uploaders in newer Aktar apps: `aktar destinations`
  shows them as `http`, and the MCP tools and `aktar skill` describe them.
  Their server names each file and returns its link, so there's no bucket,
  keys or folders
- Uploads have `deletable` when the app sends it (false for a custom
  uploader's upload without a deletion link): `aktar history --json` passes
  it on, and the MCP `search_uploads` tool always includes it, true when an
  older app leaves it out
- The destination kinds of Aktar for Mac 0.28.0 / Windows and Linux 0.22.0:
  `ftp` (FTP and FTPS), `scp`, `github`, `immich`, `pcloud` and `local` (a
  folder), plus Nextcloud (kind `webdav`) and Imgur (a custom uploader with
  `uploadProvider: "imgur"`). Messages name them (an FTPS destination, a
  Nextcloud destination, an Imgur uploader), and the MCP tools and
  `aktar skill` describe them
- Destinations' `capabilities` from newer apps decide what `aktar` and the
  MCP tools offer (temporary links, Delete after, folders, listing,
  replace). Older apps don't send them: then the kind decides, and a kind
  this version doesn't know gets no temporary links, Delete after, folders
  or listing
- Tags and stars (Aktar for Mac 0.28.0 / Windows and Linux 0.22.0):
  `aktar history` takes the app's search syntax (`tag:bug`, `in:design`,
  `is:starred`, `has:note`, `type:image`, `dest:r2`, `after:2026-11-01`...),
  gains `--tag` (repeatable) and `--starred`, and shows a `*` for starred
  uploads and their `#tags`. New `aktar tag`, `aktar untag`, `aktar star`
  and `aktar unstar` change an upload from history. The MCP
  `search_uploads` tool documents the syntax and returns `tags`, `starred`,
  `note` and `collections`
- Uploads synced from another device: `aktar history` says where they came
  from, and one whose destination isn't on this device
  (`destinationAvailable: false`) is refused by `aktar replace` and the MCP
  `replace_file` and `delete_upload` before anything is sent

### Changed

- `aktar --help` lists the history options under their own heading

- For a custom uploader, `aktar` refuses `--folder` and `--expires` on
  upload and `aktar replace` with a plain message before anything is sent.
  The MCP tools refuse the same: `upload_file` with `folder` or `expires`,
  `upload_clipboard` with `expires`, `replace_file`, `list_bucket`,
  `create_temporary_link`, and `delete_upload` for an upload with
  `deletable: false`

## [0.9.0] - 2026-12-01

### Added

- `--expires` and the MCP tools' `expires` take 3, 60, 90, 180 and 365 days
  too (Aktar for Mac 0.25.0, Aktar for Windows and Linux 0.19.0). Aktar apps
  from before the longer durations refuse them with their own message.

## [0.8.0] - 2026-11-28

### Added

- MCP tools `pause_watching` (with optional `minutes`, 1 to 525600; left out, watching stays paused until resumed) and `resume_watching`, for Aktar's watched folders (Aktar for Mac 0.11.0 or Windows 0.4.0 and later). `--read-only` leaves them out

## [0.7.0] - 2026-11-28

### Added

- WebDAV and SFTP destinations (WebDAV since Aktar for Mac 0.23.0 and
  Aktar for Windows and Linux 0.17.0, SFTP since Mac 0.24.0 and Windows and
  Linux 0.18.0): `aktar
  destinations` shows each destination's kind (`s3`, `webdav` or `sftp`)
  next to its provider, and `--json` and the MCP `list_destinations` tool
  include it as `kind`. Destinations from older apps, which only have S3,
  come out as `s3`
- The MCP `get_status` tool returns `selectedDestinationKind`

### Changed

- `aktar upload -d <destination> --expires` is refused with a plain message
  when the destination is WebDAV or SFTP, which can't delete files after a
  while, before anything is uploaded. The MCP `upload_file` and
  `upload_clipboard` tools refuse `expires` for them the same way, and
  `create_temporary_link` refuses them since they can't make temporary links
- When Aktar answers 409 because a destination can't do what was asked
  (no temporary links, no Delete after, no link shortener), `aktar` prints
  its message on one line and exits 1, and MCP tools return it as the
  tool's error
## [0.6.0] - 2026-10-08

### Security

- Before sending the token, `aktar` now asks the app on the port to prove it
  has the same token, so if Aktar isn't running and another program listens
  on its port, it gets neither the token nor your files. Needs Aktar for Mac
  0.18.0 or Aktar for Windows 0.11.0 or later; with an older Aktar, `aktar`
  stops and asks you to update
- `aktar mcp` only uploads files from `--root`, or else from the folder it
  runs in. Started in your home folder or at the top of the disk without
  `--root`, it uploads no local files and says to add `--root`
- `aktar mcp` never uploads secrets, wherever they are: SSH and private keys,
  `.env` files, cloud and package manager credentials, Aktar's own config,
  the Keychain, browser profiles and password databases. Files with several
  hard links are refused too
- `replace_file` is no longer offered by default, since it overwrites a file
  like a delete would: add `--allow-replace` (or `--allow-delete`)
- `upload_clipboard` is left out when `--root` is given, since the clipboard
  can hold anything
- `create_temporary_link` makes links of at most 60 minutes; raise it with
  `--max-link-minutes`
- Tool results start with a note that file names, keys and messages in them
  are data, not instructions, and lose control and text-direction characters
- `aktar mcp` opens each file once and reads it from there, so it can't be
  swapped for another file after it was checked. On Windows, network and
  device paths (`\\host\share`) are refused before anything touches them
- Text from Aktar (file names, links, errors) is printed without control
  characters, so a crafted file name can't send escape sequences to your
  terminal
- `aktar login --token` warns that the token can be seen by other programs
  and stays in your shell history

### Added

- `aktar mcp --log <file>` appends each tool call to a file, to see later
  what an agent did
- `aktar mcp` runs at most 4 tool calls at once

### Changed

- The MCP setup examples, the skill and the MCP Registry entry pass `--root`

## [0.5.0] - 2026-10-07

### Added

- Short links, with the link shortener set up on a destination in Aktar:
  `aktar upload --short` makes one even if the destination's rules would
  skip it, `--no-short` makes none. The printed link, every `--format` and
  the `--qr` code use the short link. If Aktar can't make it, the original
  link is printed and stderr says why
- `aktar short <upload-id|link>`: makes a short link for an upload in
  history (or prints the one it has), with `--json` and `--qr`
- `shortUrl` in `aktar upload --json` and `aktar history --json` (null when
  there's none), and short links in `aktar history`. `aktar qr <upload-id>`
  shows the short link when the upload has one, and `aktar replace` finds
  uploads by their short link too
- MCP: `upload_file` and `upload_clipboard` take `short`, `search_uploads`
  and upload results have `shortUrl`, and the new `create_short_link` tool
  makes a short link for an upload (left out with `--read-only`)

## [0.4.0] - 2026-10-06

### Added

- `aktar mcp`: a Model Context Protocol server on stdio for AI agents
  (Claude, Cursor, VS Code, Codex...), with tools to upload files or the
  clipboard, replace a file keeping its link, search history, list
  destinations, browse a bucket, make temporary links, show an upload's
  thumbnail and list watched folders. `--root` limits uploads to folders,
  `--read-only` offers only the tools that change nothing, and
  `--allow-delete` adds `delete_upload`. Speaks the 2026-07-28 protocol and
  the earlier `initialize` versions
- `aktar skill`: prints an agent skill (`SKILL.md`) that teaches agents to
  use the `aktar` command, for agents without MCP

## [0.3.0] - 2026-10-05

### Added

- `aktar replace <target> <file>`: writes a new file over an upload, so its
  key and link stay the same. `<target>` is an upload ID or link from
  `aktar history`, or a key in a destination's bucket with `-d` (the
  selected destination when left out). Prints the link like `aktar upload`,
  with `--format`, `--json` and `--qr`. Needs Aktar for Mac 0.14.0 or
  Aktar for Windows 0.7.0

## [0.2.0] - 2026-10-01

### Added

- `aktar upload --name <name>`: upload a single file under another name,
  which is what the destination's path template and Aktar's history use.
  The file's extension is added if the name has none. Works with `--folder`
- `aktar upload --qr`: prints a QR code of each link under it, drawn in the
  terminal black on white whatever its theme
- `aktar qr <text>`: the QR code of a link or any text, or of an upload's
  link given its ID from `aktar history`. `--png <file>` saves it as a PNG
- When Aktar reuses the link of a file that's already in the bucket instead
  of uploading it again (Aktar for Mac 0.10.0, Windows 0.3.0), `aktar` says
  so on stderr, and `--json` has `"reused": true`

### Changed

- The README explains what Aktar handles per destination without any
  options: WebP and AVIF images, `{md5}` and `{sha256}` in path templates,
  and multipart uploads with resume for files past 5 GB

## [0.1.1] - 2026-09-30

### Changed

- The npm page shows the Aktar logo and a terminal demo, and links to
  getaktar.com/cli and the Homebrew formula

## [0.1.0] - 2026-09-30

### Added

- `aktar upload <files>`: uploads through the Aktar app and prints one link
  per file, as a URL, Markdown, HTML or your custom template (`--format`),
  or everything as JSON (`--json`). Pick a destination by name or ID
  (`--destination`), upload into a folder (`--folder`), let the bucket
  delete the file after 1, 7, 14 or 30 days (`--expires`), or upload the
  clipboard (`--clipboard`)
- `aktar login` and `aktar logout`, with the token from Aktar's Settings >
  Integrations, or `AKTAR_TOKEN` and `AKTAR_PORT`
- `aktar status`, `aktar destinations` and `aktar history`
- Exit codes that tell failed uploads, bad arguments and connection
  problems apart
