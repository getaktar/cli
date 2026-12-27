<p align="center">
  <img src="https://raw.githubusercontent.com/getaktar/cli/main/docs/logo.png" alt="Aktar" width="96" height="96">
</p>

<h1 align="center">Aktar CLI</h1>

<p align="center">
  Upload files to your own storage (S3, Cloudflare R2, Backblaze B2, WebDAV, SFTP, FTP, GitHub and more) from the terminal, and get the link.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@getaktar/cli"><img src="https://img.shields.io/npm/v/@getaktar/cli?color=125efe" alt="npm version"></a>
  <a href="https://github.com/getaktar/cli/actions/workflows/ci.yml"><img src="https://github.com/getaktar/cli/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/getaktar/cli/blob/main/LICENSE"><img src="https://img.shields.io/npm/l/@getaktar/cli?color=125efe" alt="MIT license"></a>
  <a href="https://mcpservers.org/servers/getaktar/cli"><img src="https://mcpservers.org/badge.svg" alt="Listed on mcpservers.org"></a>
  <a href="https://glama.ai/mcp/servers/getaktar/cli"><img src="https://glama.ai/mcp/servers/getaktar/cli/badges/score.svg" alt="Aktar MCP server on Glama"></a>
</p>

![aktar upload in a terminal: links, Markdown and JSON output](https://raw.githubusercontent.com/getaktar/cli/main/docs/demo.png)

The `aktar` command talks to the [Aktar](https://getaktar.com) app on your Mac or Windows PC, so it uses the destinations, keys, path templates and link settings you already set up there. Your storage keys never leave the app.

```bash
$ aktar upload screenshot.png
https://files.example.com/2026/09/7f3c2a91.png
```

## Install

```bash
npm install -g @getaktar/cli
# or
brew install getaktar/tap/aktar-cli
```

Or run it without installing: `npx @getaktar/cli upload file.png`.

Requires Node.js 18 or later and Aktar for Mac 0.18.0 or Aktar for Windows 0.11.0 or later (earlier versions of the CLI work with Aktar for Mac 0.4.0 and later).

## Connect to Aktar

1. In Aktar, open **Settings > Integrations** and turn on **Allow local connections**.
2. Copy the token shown there.
3. Run:

```bash
aktar login
```

and paste the token when asked (avoid `aktar login --token <token>`: other programs can see command lines, and it stays in your shell history). It's checked against Aktar and saved to `~/.config/aktar/cli.json` (`%APPDATA%\aktar\cli.json` on Windows), readable only by you. You can also pipe it in (`pbpaste | aktar login`) or set `AKTAR_TOKEN` (and `AKTAR_PORT` if you changed the port) instead.

Newer versions of Aktar can hand out a token per client (**New Token…** in Settings > Integrations, full access or read only), so the CLI can have its own and you can revoke it without touching other integrations. Log in with that token the same way. `aktar tokens` lists the app's tokens (names, access, last used, never the tokens themselves) and marks the one the CLI uses; it needs a full-access token, and an older Aktar with a single token answers that it can't list tokens.

## Usage

```bash
aktar upload report.pdf                     # prints the link
aktar upload *.png -f markdown              # one Markdown image per file
aktar upload build.zip -d Builds            # pick a destination by name or ID
aktar upload notes.txt --folder docs/2026   # keep the name, upload into a folder
aktar upload IMG_4021.jpg --name cover      # upload as cover.jpg
aktar upload log.txt --expires 7            # delete after 7 days
aktar upload --clipboard                    # the file or image on the clipboard
aktar upload demo.mp4 --qr                  # the link and a QR code to open it on your phone
aktar upload talk.pdf --short               # a short link from the destination's link shortener
aktar upload photo.jpg --json               # full details as JSON
aktar upload report.html --page             # its share page's link: the report opens in the browser

aktar status                                # which Aktar and destination you're connected to
aktar destinations                          # list destinations and their kind (* marks the selected one)
aktar tokens                                # list Aktar's API tokens (* marks the one aktar uses)
aktar history invoice -n 5                  # search recent uploads
aktar history 'tag:bug type:image after:2026-11-01'  # Aktar's search syntax
aktar history --tag bug --starred           # starred uploads tagged bug
aktar tag 0B6C2F8E-3D1A-4C55-9E2B-7A41D0C3E9F1 bug ui  # tag an upload (untag removes)
aktar star 0B6C2F8E-3D1A-4C55-9E2B-7A41D0C3E9F1     # star an upload (unstar removes)
aktar replace 0B6C2F8E-3D1A-4C55-9E2B-7A41D0C3E9F1 v2.png  # new file, same link
aktar replace docs/guide.pdf guide.pdf -d Docs  # replace a key in a destination's bucket
aktar qr https://example.com                # a QR code of any link or text
aktar capture --upload                      # screenshot the main display and print its link
aktar record start --max-seconds 120        # record the screen; aktar record stop uploads it
aktar ocr screenshot.png                    # the text in an image
aktar gallery <id> <id>                     # one gallery page of uploads from history
aktar request --title "Logos" --hours 48    # a link others upload files to
aktar stats --days 7                        # uploads and bytes per destination
aktar views 0B6C2F8E-3D1A-4C55-9E2B-7A41D0C3E9F1  # views and downloads counted by Aktar Edge
aktar comments 0B6C2F8E-3D1A-4C55-9E2B-7A41D0C3E9F1 --on  # comments and reactions on its share page (Aktar Edge)
aktar upload contract.pdf --downloads 1     # a one-time link (Aktar Edge); the file goes with the download
aktar link 0B6C2F8E-3D1A-4C55-9E2B-7A41D0C3E9F1 --downloads 3  # a copy that stops after 3 downloads
aktar link 0B6C2F8E-3D1A-4C55-9E2B-7A41D0C3E9F1 --expires 30d  # a private link for 30 days (over 7 needs Aktar Edge)
aktar check Screenshots                     # check an S3 bucket's settings (exit 1 on a problem)
aktar gif <upload-id>                       # make a video upload into a GIF and upload it
aktar qr 0B6C2F8E-3D1A-4C55-9E2B-7A41D0C3E9F1  # a QR code of an upload in history
aktar short 0B6C2F8E-3D1A-4C55-9E2B-7A41D0C3E9F1  # a short link for an upload in history
```

Without `-d`, files go to the destination selected in Aktar's menu bar. Uploads show up in Aktar's history like any other.

`--downloads <n>` (1 to 100) needs a destination with Aktar Edge: the link stops after that many downloads and the file is deleted with the last one. It skips the path template, share page and short link. `aktar link <upload> --downloads <n>` does the same for a file already uploaded, as a copy, and leaves the upload's own link working.

`aktar comments <upload>` prints whether comments and reactions are on for the upload's share page (the gallery page for a gallery), whether Turnstile checks them or only rate limits, the reaction counts and the comments (ID, name, date, text). `--on` and `--off` turn them on and off, `--delete <comment-id>` deletes one. It needs Aktar Edge on the destination and a share page (`aktar page` makes one).

`aktar link <upload> --expires <time>` prints a private link that works for `30m`, `12h`, `7d`, `30d`, `1y` (a number alone is days) or until the end of a date (`2027-03-31`). Up to 7 days it's a presigned URL; longer ones need Aktar Edge on the destination, which signs them.

`--format` chooses what's printed: `url` (default), `markdown`, `html`, or `custom` (your template from Aktar). `--expires` takes 1, 3, 7, 14, 30, 60, 90, 180 or 365 days and needs Aktar's auto-delete rule for that duration on the destination; without it, files are kept. Aktar apps from before the longer durations accept only 1, 7, 14 and 30, and a bucket they set up has only those four rules: Check Again under Auto-Delete in the destination's settings adds the rest.

Each destination has a kind of storage: `s3` (Cloudflare R2, Amazon S3, Backblaze B2, MinIO and other S3-compatible storage), `webdav` (Aktar for Mac 0.23.0 / Windows and Linux 0.17.0 and later; Nextcloud too, provider `nextcloud`), `sftp`, `http` (a custom uploader: a ShareX-style HTTP upload server, or Imgur with `uploadProvider` `imgur`), and from Aktar for Mac 0.28.0 / Windows and Linux 0.22.0 `ftp` (FTP and FTPS, provider `ftps`), `scp`, `github`, `immich`, `pcloud` and `local` (a folder on that computer); older apps only have `s3`. `aktar destinations` shows it next to the provider, and `--json` has it as `kind`. Newer apps also say what each destination can do in `capabilities` (`keys`, `list`, `temporaryLinks`, `expiryRules`, `keyLinks`, `delete`...); with older apps `aktar` goes by the kind, and a kind it doesn't know gets no temporary links, Delete after, folders or browsing. Only S3 destinations delete files after a while or make temporary links, so `aktar upload -d <destination> --expires` is refused for the others before anything is uploaded. A custom uploader's or Immich's server names each file and returns its link, so it has no keys or folders either: `--folder` and `aktar replace` are refused for it, and its uploads can be deleted from Aktar only when the server gave a deletion link (`"deletable": false` in `aktar history --json` when it didn't; older apps leave `deletable` out, which means they can be deleted). Always use an upload's `url`: for some kinds (pCloud, Nextcloud share links, a folder without a public base URL) it isn't the public base URL plus the key. When Aktar itself turns a request down because the destination can't do it (HTTP 409), `aktar` prints Aktar's message on one line and exits 1.

### Tags, stars and other devices

With Aktar for Mac 0.28.0 / Windows and Linux 0.22.0, `aktar history [search]` takes the app's search syntax: words match names, notes, tags and the text in images, and `tag:bug`, `-tag:bug`, `in:"Q4 launch"` (a collection), `is:starred`, `has:note`, `has:tag`, `has:text`, `type:image` (`video`, `audio`, `pdf`, `text`, `archive`, `other`), `dest:r2`, `after:2026-11-01` and `before:2026-12-01` filter. `--tag <name>` (repeatable) and `--starred` filter too. `aktar history` marks starred uploads with `*` and lists their tags as `#tag`; `--json` has `starred`, `note`, `tags` and `collections`.

`aktar tag <upload> <tag>...` adds tags to an upload from history (by ID, link or short link; a new name becomes a tag), `aktar untag` removes them, `aktar star` and `aktar unstar` star it or take the star off. `--json` prints the upload. Older apps answer that they need updating.

With history sync, uploads from your other devices show up in `aktar history` with where they came from (`origin`). One whose destination isn't on this computer (`"destinationAvailable": false`) can't be replaced or deleted here: `aktar replace` refuses it, and so do the MCP tools.

`--name` uploads a single file under another name: it's what `{filename}` and `{ext}` in the destination's path template become, and what Aktar's history shows. If the name has no extension, the file's own is added (`--name cover` uploads `IMG_4021.jpg` as `cover.jpg`); if it has one, it's used as given. With `--folder`, it's the name inside the folder.

If the same file (same contents, destination and expiry) is already in the bucket, Aktar doesn't upload it again and gives you the existing link. `aktar` prints the link as usual and notes it on stderr (`aktar: photo.jpg: already uploaded, reused the existing link`), so scripts reading stdout still get one link per file. This needs Aktar for Mac 0.10.0 or Windows 0.3.0.

### Short links

If a destination has a link shortener set up in Aktar (Shlink, YOURLS, Kutt, Dub, Short.io or your own), Aktar shortens its links following that destination's rules, and `aktar` prints the short link. `--format` uses it too: the Markdown, HTML and custom formats come from Aktar with the short link in them.

- `--short` makes a short link for this upload even if the destination's "Only shorten links longer than" rule would skip it. It fails if the destination has no link shortener.
- `--no-short` makes none this time.

If Aktar can't make the short link (the shortener is down, say), the upload still goes through: `aktar` prints the original link and notes it on stderr (`aktar: talk.pdf: couldn't make a short link, printed the original link: ...`).

`aktar short <upload-id|link>` makes a short link for an upload already in history, found by its ID, link or short link, and prints it. If it already has one, that's the one printed. `--json` prints the short link's details (provider, status, clicks when the shortener counts them), `--qr` adds its QR code. `aktar history` shows each upload's short link after its link.

Older versions of Aktar, and Aktar for Windows until it has short links, ignore `--short` and `--no-short`.

### QR codes

`aktar upload --qr` prints a QR code under each link, so you can open it on your phone. The QR code is always of the link itself (the short link, if there is one), whatever `--format` prints. It's drawn black on white in the terminal, whatever its theme; when the output isn't a terminal, or `NO_COLOR` is set, it's drawn without colors (light modules as blocks), which phone cameras read on a light or dark background. `--qr` can't be combined with `--json`.

`aktar qr <text>` shows the QR code of any link or text; quote text with spaces. Given an upload ID from `aktar history --json`, it shows that upload's link (its short link, if it has one) and its QR code. `--png <file>` saves the QR code as a PNG instead:

```bash
aktar qr https://files.example.com/2026/09/7f3c2a91.png --png link.png
```

### What Aktar does for you

The app does the work per destination, so the CLI needs nothing extra for it:

- Converting images to WebP or AVIF, if the destination is set to
- `{md5}` and `{sha256}` in path templates, to name files by their contents
- Big files: past 5 GB, Aktar uploads in parts and resumes after a dropped connection. `aktar` streams the file to the app, so its size doesn't matter

The link `aktar` prints is the one for the file as stored, after any conversion.

### JSON output

`aktar upload --json` prints an array with one entry per uploaded file:

```json
[
  {
    "id": "0B6C…",
    "filename": "photo.jpg",
    "objectKey": "2026/09/7f3c2a91.jpg",
    "url": "https://files.example.com/2026/09/7f3c2a91.jpg",
    "shortUrl": null,
    "destinationId": "5D1A…",
    "destinationName": "Screenshots",
    "mimeType": "image/jpeg",
    "size": 482113,
    "createdAt": "2026-09-30T12:00:00Z",
    "expiresAt": null,
    "formats": { "url": "…", "markdown": "…", "html": "…", "custom": "…" },
    "reused": false
  }
]
```

`reused` is `true` when nothing was uploaded because the file was already there; older versions of Aktar leave it out. `shortUrl` is the upload's short link, or `null` when it has none; `formats` already use it. When Aktar couldn't make the short link, `shortLinkError` says why. `aktar history --json` has `shortUrl` too.

### Exit codes

| Code | Meaning |
|---|---|
| 0 | Everything worked |
| 1 | At least one upload or request failed (the others still went through) |
| 2 | Bad arguments, or a file that doesn't exist (nothing was uploaded) |
| 3 | Not logged in, Aktar isn't running, its local API is off, the token is wrong, or the app on the port couldn't prove it's Aktar (or is too old to) |

## AI agents (MCP and skill)

### MCP server

`aktar mcp` runs a [Model Context Protocol](https://modelcontextprotocol.io) server, so Claude, Cursor, VS Code, Codex and other agents can upload through Aktar, find past uploads and make links. Connect Aktar first (`aktar login`), then add it to your agent with the folder it may upload files from:

```bash
claude mcp add aktar -- aktar mcp --root ~/Projects    # Claude Code
codex mcp add aktar -- aktar mcp --root ~/Projects     # Codex
```

For Claude Desktop, Cursor, VS Code and others that take a JSON config:

```json
{
  "mcpServers": {
    "aktar": { "command": "aktar", "args": ["mcp", "--root", "/Users/you/Projects"] }
  }
}
```

Without a global install, use `"command": "npx", "args": ["-y", "@getaktar/cli", "mcp", "--root", "/Users/you/Projects"]`.

| Tool | What it does |
|---|---|
| `upload_file` | Upload a file (destination, name, folder, expiry, short link, download limit with Aktar Edge optional) and return its link, Markdown and HTML. `sharePage: true` also makes its share page, where an HTML report opens as a page |
| `upload_clipboard` | Upload what's on the clipboard (left out with `--root`) |
| `replace_file` | Write a new file over an upload or any file in a bucket, keeping its link (not for custom uploaders or Immich, or uploads whose destination isn't on this device; only with `--allow-replace` or `--allow-delete`; Mac 0.14.0 / Windows 0.7.0) |
| `create_short_link` | A short link for an upload, from its destination's link shortener |
| `search_uploads` | Search upload history with Aktar's search syntax (`tag:bug is:starred type:image`...), with each upload's short link, tags, star and note |
| `list_destinations` | Destinations, their kind (`s3`, `webdav`, `sftp`, `ftp`, `scp`, `github`, `immich`, `pcloud`, `local`, `http` for a custom uploader), what each can do (`capabilities`) and what file types each is used for |
| `list_bucket` | Browse a bucket's folders and files (not for custom uploaders, Immich or SCP, which can't list) |
| `create_temporary_link` | A link that stops working after a while (presigned URL). This gives access: anyone with the link can download the file until it expires, even from a private bucket. At most 60 minutes unless `--max-link-minutes` allows more (up to a year; over 7 days only on destinations with Aktar Edge). Only `s3` destinations; the other kinds are refused with a plain message |
| `get_thumbnail` | A preview image of an upload (Mac 0.13.0 / Windows 0.6.0) |
| `list_watched_folders` | Watched folders and their status |
| `pause_watching` | Pause watched folders, for a number of minutes or until resumed (Mac 0.11.0 / Windows 0.4.0) |
| `resume_watching` | Resume watched folders |
| `get_status` | Check the connection |
| `capture_screenshot` | A screenshot of a display or a window (by title), as an image or uploaded with its link. Aktar shows a notification every time (Mac 0.30.0 / desktop 0.24.0, as are the tools below) |
| `start_recording` | Start recording the screen as an MP4; it stops by itself after `maxSeconds` (default 60, at most 600). Aktar shows its recording indicator |
| `stop_recording` | Stop the recording, upload it and return its link |
| `get_recording` | Whether Aktar is recording, and for how long |
| `read_text` | The text in an image file inside `--root`, recognized on this computer, with each line's position |
| `create_gallery` | One gallery page of uploads already made |
| `create_share_page` | An upload's share page (made when it has none and its destination allows pages) |
| `create_file_request` | A link others upload files to, until it expires (at most 7 days) or is full |
| `get_stats` | Uploads and bytes in the last days, per destination |
| `get_views` | Views and downloads of an upload, counted by Aktar Edge |
| `get_comments` | Reactions and comments on an upload's share page, and whether they're on (Aktar Edge) |
| `set_comments` | Turn comments and reactions on or off for an upload's share page (Aktar Edge) |
| `check_bucket` | Check an S3 destination's bucket settings (read-only) |
| `convert_to_gif` | Make a video upload into a GIF and upload it |
| `delete_comment` | Delete a comment from an upload's share page (only with `--allow-delete`; Aktar Edge) |
| `delete_upload` | Delete an upload from its storage (only with `--allow-delete`). Only uploads with `deletable` in `search_uploads` (not a custom uploader's without a deletion link, or one whose destination isn't on this device) |

Uploading publishes a file, so keep an eye on what your agent sends. Your agent asks before calling a tool unless you allow it, and the server limits what it can reach:

- `--root <folder>`: only upload files from this folder (repeat for more). Paths are resolved, symlinks included, before they're checked. Without `--root`, files come only from the folder the server runs in (agents usually start it in your project). If that's your home folder or the top of the disk, as some apps do, local files aren't uploaded at all until you add `--root`. `--root ~` or `--root /` allow more, if you really want that.
- Secrets are never uploaded, wherever they are: SSH and private keys (`id_rsa`, `id_ed25519`, `*.pem`, `*.p12`, `*.pfx`...), `.env` files, `~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.azure`, `~/.config/gcloud`, `~/.kube`, `~/.docker`, `~/.netrc`, `~/.npmrc`, `~/.pypirc`, `~/.git-credentials`, Aktar's own config, the Keychain, browser profiles and password databases (`*.kdbx`). Files with several hard links aren't uploaded either. To share one of these, upload it yourself with `aktar upload`.
- `--read-only`: only the tools that change nothing (search, list, temporary links, thumbnails, reading text, stats). Screenshots and recordings are left out.
- The screen tools capture whatever is on the screen. Their descriptions say so, so your agent asks first; Aktar notifies you of every screenshot and shows its indicator while recording, and it only answers full-access tokens for them.
- `--allow-replace`: also offer `replace_file`, which overwrites files in a bucket. It's left out by default because the old contents are gone, like a delete.
- `--allow-delete`: also offer `delete_upload` and `delete_comment` (and `replace_file`).
- `--max-link-minutes <n>`: let `create_temporary_link` make links that work for up to `n` minutes (default 60, at most 10080, 7 days).
- `--log <file>`: append each tool call (time, tool, arguments, result) to a file only you can read, to see later what an agent did.

```bash
claude mcp add aktar -- aktar mcp --root ~/Projects --root ~/Desktop --allow-replace
```

Tool results start with a note that file names, keys and messages inside come from files and buckets, so agents treat them as data rather than instructions; control and text-direction characters are removed from them.

The server speaks both the current per-request protocol (2026-07-28) and the earlier `initialize` versions (2024-11-05 to 2025-11-25).

### Agent skill

Agents that use [skills](https://agentskills.io) but not MCP can use the CLI directly. `aktar skill` prints a `SKILL.md` that teaches them how:

```bash
mkdir -p ~/.claude/skills/aktar && aktar skill > ~/.claude/skills/aktar/SKILL.md
```

### Checking it's Aktar

Before sending the token, `aktar` asks the app on the port to prove it has the same token (without sending it), so if Aktar isn't running and another program is listening on its port, that program gets neither the token nor your files. This needs Aktar for Mac 0.18.0 or Aktar for Windows 0.11.0 or later; with an older Aktar, `aktar` stops and asks you to update. The check also names the token by its id (the first 16 hex characters of its SHA-256, `client=` on `/v1/hello`), so an Aktar with several tokens answers with the one `aktar` has; older apps ignore it and answer with their only token.

## Typora

In Typora, open **Settings > Image > Image Upload**, choose **Custom Command** and enter:

```
aktar upload
```

Typora passes the image paths and reads one link per line. Click **Test Uploader** to check it.

## Links

- Website: https://getaktar.com/cli/
- Aktar for Mac and Windows: https://getaktar.com
- Homebrew: `brew install getaktar/tap/aktar-cli`

## License

MIT
