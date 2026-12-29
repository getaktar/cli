import { access, readFile, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import {
  AktarError,
  Client,
  DEFAULT_PORT,
  NOT_ON_THIS_DEVICE_MESSAGE,
  NOT_S3_MESSAGE,
  aDestinationKind,
  isOnThisDevice,
  supports,
  tokenId,
  type Destination,
  type OutputFormat,
  type Upload,
} from "./api.js";
import { nameGroup, runInOrder } from "./batch.js";
import { configPath, loadConnection, parsePort, removeConnection, saveConnection } from "./config.js";
import { DEFAULT_MAX_LINK_MINUTES, MAX_LINK_MINUTES, mcpRoots, serveMCP } from "./mcp.js";
import { encodeQR, qrPNG, qrText } from "./qr.js";

export const VERSION = "0.14.0";

/** What `run` talks to, so tests can pass their own. */
export type IO = {
  stdout: NodeJS.WritableStream & { isTTY?: boolean };
  stderr: NodeJS.WritableStream & { isTTY?: boolean };
  stdin: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (mode: boolean) => unknown };
  env: NodeJS.ProcessEnv;
};

/** Exit codes: 0 fine, 1 a request failed, 2 bad usage, 3 can't reach or authenticate with Aktar. */
const EXIT = { ok: 0, failed: 1, usage: 2, connection: 3 } as const;

class UsageError extends Error {}

const FORMATS: OutputFormat[] = ["url", "markdown", "html", "custom"];
const EXPIRY_DAYS = [0, 1, 3, 7, 14, 30, 60, 90, 180, 365];
const UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const HELP = `aktar ${VERSION}: upload files to your own storage through the Aktar app

Usage:
  aktar upload <file>... [options]   Upload files and print their links
  aktar upload --clipboard           Upload the file or image on the clipboard
  aktar replace <target> <file>      Replace an upload's file and keep its link; <target> is an
                                     upload ID or link from history, or a key with -d
  aktar short <upload-id|link>       Make a short link for an upload from history, or show the one it has
  aktar qr <link|text|upload-id>     Show a QR code (an upload ID from history shows its link)
  aktar login [--token <token>]      Save the token from Aktar's Settings > Integrations
  aktar logout                       Forget the saved token
  aktar status                       Check the connection to Aktar
  aktar tokens                       List Aktar's API tokens and show which one this CLI uses
  aktar destinations                 List destinations and their kind of storage (s3, webdav, sftp, ftp, scp,
                                     github, immich, pcloud, local, http); "edge" marks Aktar Edge
  aktar link <upload> [options]      Make a link to an upload from history that stops after some downloads
                                     (--downloads) or on a date (--expires), with Aktar Edge
  aktar views <upload>               Views and downloads Aktar Edge counted for an upload (its ID or link)
  aktar comments <upload> [options]  Reactions and comments on an upload's share page (Aktar Edge); --on or
                                     --off turns them on or off, --delete <comment-id> deletes one
  aktar history [search]             List recent uploads; search takes Aktar's syntax (tag:bug is:starred
                                     in:design type:image dest:r2 after:2026-11-01 ...)
  aktar tag <upload> <tag>...        Tag an upload from history (its ID or link); untag removes tags
  aktar star <upload>                Star an upload from history; unstar removes the star
  aktar capture [options]            Take a screenshot (Aktar shows a notification); saves a PNG, or uploads
                                     it with --upload and prints the link
  aktar record start [options]       Start recording the screen (stops by itself after --max-seconds)
  aktar record stop                  Stop the recording, upload it and print its link
  aktar record status                Show whether Aktar is recording
  aktar ocr <image>                  Print the text in an image, recognized on this computer
  aktar gallery <upload>...          Put uploads from history (IDs or links) on one gallery page
  aktar page <upload>                Print an upload's share page link, making the page if it has none
  aktar request [options]            Make a link others can upload files to
  aktar stats [--days <n>]           Uploads and bytes in the last days (default 30), per destination
  aktar check [destination]          Check an S3 bucket's settings (public access, CORS, lifecycle rules,
                                     versioning...) without changing anything; default: the selected one
  aktar gif <upload>                 Make a video upload from history (its ID or link) into a GIF and upload it
  aktar mcp [options]                Run an MCP server on stdio, for AI agents (Claude, Cursor, VS Code...)
  aktar skill                        Print the agent skill (SKILL.md) that teaches agents to use aktar

Upload options:
  -d, --destination <name|id>  Destination to upload to (default: the one selected in Aktar)
  -f, --format <format>        url (default), markdown, html or custom (your template in Aktar)
      --name <name>            Upload one file under this name (keeps its extension if <name> has none)
      --folder <path>          Keep the file name and upload into this folder (not with custom uploaders)
      --expires <days>         Delete after 1, 3, 7, 14, 30, 60, 90, 180 or 365 days (S3 destinations with
                               Aktar's auto-delete rules for that duration)
      --short                  Make a short link, even if the destination's rules would skip it
      --no-short               Don't make a short link this time
      --qr                     Also print a QR code of each link
      --clipboard              Upload what's on the clipboard instead of files
      --page                   Also make each upload's share page and print the page's link: an HTML
                               report opens in the browser, other files get a preview and a download button
      --downloads <n>          Stop the link after 1 to 100 downloads and delete the file with the last one
                               (destinations with Aktar Edge; 1 makes a one-time link)

Link options:
      --downloads <n>          The link stops after 1 to 100 downloads; the upload's own link keeps working
      --expires <time>         The link works for 30m, 12h, 7d, 30d, 1y (a number alone is days) or until
                               the end of a date (YYYY-MM-DD); over 7 days needs Aktar Edge

Comments options:
      --on / --off             Turn comments and reactions on or off for the upload's share page
      --delete <comment-id>    Delete a comment (its ID from aktar comments)

Capture and record options:
      --display <n>            Display to capture or record (1 = the main one, the default)
      --window <title>         The first window whose title contains this text, instead of a display
      --upload                 Upload the screenshot and print its link (capture)
  -o, --output <file>          Where to save the screenshot (capture; default: Screenshot <time>.png here)
      --audio / --no-audio     Record the computer's sound, or none (default: Aktar's settings)
      --max-seconds <n>        Stop recording by itself after this many seconds (default 60, at most 600)

Request options:
      --title <text>           What the page asks for
      --note <text>            A note on the page
      --hours <n>              How long it takes files (default 24, at most 168)
      --max-files <n>          How many files it takes (default 10, at most 20)
      --max-mb <n>             The largest file it takes, in MB (default 2000, at most 5000)

QR options:
      --png <file>             Save the QR code as a PNG instead of printing it

MCP options:
      --root <folder>          Only upload files from this folder (repeat for more; default: the working
                               directory, none when that's your home folder or the top of the disk)
      --read-only              Only offer tools that change nothing in a bucket (search, list, links, thumbnails)
      --allow-replace          Also offer replace_file, which overwrites files in a bucket
      --allow-delete           Also offer delete_upload, delete_comment and replace_file
      --max-link-minutes <n>   Longest temporary link create_temporary_link makes (default ${DEFAULT_MAX_LINK_MINUTES}, at most
                               525600; over 10080, 7 days, only on destinations with Aktar Edge)
      --log <file>             Append each tool call to this file

History options:
  -n, --limit <n>              Uploads to list (default 20)
      --tag <name>             Only uploads with this tag (repeat for more: all of them)
      --starred                Only starred uploads

Other options:
      --json                   Print JSON instead of text
      --port <port>            Aktar's local API port (default ${DEFAULT_PORT})
  -h, --help                   Show this help
  -v, --version                Show the version

The token and port can also come from AKTAR_TOKEN and AKTAR_PORT.
`;

export async function run(argv: string[], io: IO): Promise<number> {
  const out = (text: string) => io.stdout.write(`${text}\n`);
  const err = (text: string) => io.stderr.write(`${text}\n`);

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        destination: { type: "string", short: "d" },
        format: { type: "string", short: "f" },
        name: { type: "string" },
        folder: { type: "string" },
        expires: { type: "string" },
        qr: { type: "boolean" },
        short: { type: "boolean" },
        "no-short": { type: "boolean" },
        png: { type: "string" },
        clipboard: { type: "boolean" },
        limit: { type: "string", short: "n" },
        tag: { type: "string", multiple: true },
        starred: { type: "boolean" },
        json: { type: "boolean" },
        token: { type: "string" },
        port: { type: "string" },
        root: { type: "string", multiple: true },
        "read-only": { type: "boolean" },
        "allow-delete": { type: "boolean" },
        "allow-replace": { type: "boolean" },
        "max-link-minutes": { type: "string" },
        log: { type: "string" },
        display: { type: "string" },
        window: { type: "string" },
        upload: { type: "boolean" },
        output: { type: "string", short: "o" },
        audio: { type: "boolean" },
        "no-audio": { type: "boolean" },
        "max-seconds": { type: "string" },
        title: { type: "string" },
        note: { type: "string" },
        hours: { type: "string" },
        "max-files": { type: "string" },
        "max-mb": { type: "string" },
        days: { type: "string" },
        downloads: { type: "string" },
        page: { type: "boolean" },
        on: { type: "boolean" },
        off: { type: "boolean" },
        delete: { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (error) {
    err(`aktar: ${(error as Error).message}`);
    err("Run aktar --help for usage.");
    return EXIT.usage;
  }
  const { values: options, positionals } = parsed;
  const [command, ...args] = positionals;

  if (options.version) {
    out(VERSION);
    return EXIT.ok;
  }
  if (options.help || !command || command === "help") {
    io.stdout.write(HELP);
    return command || options.help ? EXIT.ok : EXIT.usage;
  }

  try {
    switch (command) {
      case "upload":
        return await upload(args, options, io, out, err);
      case "replace":
        return await replace(args, options, io, out);
      case "short":
        return await short(args, options, io, out);
      case "qr":
        return await qr(args, options, io, out);
      case "login":
        return await login(options, io, out, err);
      case "logout":
        await removeConnection(io.env);
        out("Logged out.");
        return EXIT.ok;
      case "status":
        return await status(options, io, out);
      case "tokens":
        if (args.length > 0) throw new UsageError("aktar tokens takes no arguments.");
        return await tokens(options, io, out);
      case "destinations":
        return await destinations(options, io, out);
      case "history":
        return await history(args, options, io, out);
      case "views":
        return await views(args, options, io, out);
      case "link":
        return await link(args, options, io, out);
      case "comments":
        return await comments(args, options, io, out);
      case "tag":
      case "untag":
        return await tag(command, args, options, io, out);
      case "star":
      case "unstar":
        return await star(command, args, options, io, out);
      case "capture":
        if (args.length > 0) throw new UsageError("aktar capture takes no arguments; use --display or --window.");
        return await capture(options, io, out, err);
      case "record":
        return await record(args, options, io, out, err);
      case "ocr":
        return await ocr(args, options, io, out);
      case "gallery":
        return await gallery(args, options, io, out);
      case "page":
        return await page(args, options, io, out);
      case "request":
        if (args.length > 0) throw new UsageError("aktar request takes no arguments; see its options in aktar --help.");
        return await request(options, io, out);
      case "check":
        if (args.length > 1) throw new UsageError("aktar check takes one destination (name or ID).");
        return await check(args[0], options, io, out);
      case "gif":
        return await gif(args, options, io, out, err);
      case "stats":
        if (args.length > 0) throw new UsageError("aktar stats takes no arguments.");
        return await stats(options, io, out);
      case "mcp":
        return await mcp(args, options, io);
      case "skill":
        if (args.length > 0) throw new UsageError("aktar skill takes no arguments.");
        io.stdout.write(await readFile(new URL("../../skills/aktar/SKILL.md", import.meta.url), "utf8"));
        return EXIT.ok;
      default:
        throw new UsageError(`Unknown command "${command}".`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      err(`aktar: ${plain(error.message)}`);
      err("Run aktar --help for usage.");
      return EXIT.usage;
    }
    if (error instanceof AktarError) {
      err(`aktar: ${plain(error.message)}`);
      if (error.kind === "unauthorized") err("The token doesn't match Aktar's anymore. Run aktar login again.");
      return error.kind === "request-failed" || error.kind === "conflict" ? EXIT.failed : EXIT.connection;
    }
    err(`aktar: ${plain((error as Error).message)}`);
    return EXIT.failed;
  }
}

type Options = {
  destination?: string;
  format?: string;
  name?: string;
  folder?: string;
  expires?: string;
  qr?: boolean;
  short?: boolean;
  "no-short"?: boolean;
  png?: string;
  clipboard?: boolean;
  limit?: string;
  tag?: string[];
  starred?: boolean;
  json?: boolean;
  token?: string;
  port?: string;
  root?: string[];
  "read-only"?: boolean;
  "allow-delete"?: boolean;
  "allow-replace"?: boolean;
  "max-link-minutes"?: string;
  log?: string;
  downloads?: string;
  page?: boolean;
  on?: boolean;
  off?: boolean;
  delete?: string;
  display?: string;
  window?: string;
  upload?: boolean;
  output?: string;
  audio?: boolean;
  "no-audio"?: boolean;
  "max-seconds"?: string;
  title?: string;
  note?: string;
  hours?: string;
  "max-files"?: string;
  "max-mb"?: string;
  days?: string;
};

/** As many as the apps upload at once themselves. */
const UPLOADS_AT_ONCE = 3;

class NotConnectedError extends AktarError {}

async function client(options: Options, io: IO): Promise<Client> {
  const connection = await loadConnection(io.env);
  if (!connection) {
    throw new NotConnectedError(
      "not-running",
      "Not connected to Aktar yet. Run aktar login with the token from Aktar's Settings > Integrations.",
    );
  }
  const port = parsePort(options.port);
  if (Number.isNaN(port)) throw new UsageError("--port must be a number between 1 and 65535.");
  return new Client({ ...connection, port: port ?? connection.port });
}

// MARK: - upload

async function upload(files: string[], options: Options, io: IO, out: (t: string) => void, err: (t: string) => void) {
  const format = (options.format ?? "url") as OutputFormat;
  if (!FORMATS.includes(format)) throw new UsageError(`--format must be one of ${FORMATS.join(", ")}.`);
  const expires = options.expires === undefined ? undefined : Number(options.expires);
  if (expires !== undefined && !EXPIRY_DAYS.includes(expires)) {
    throw new UsageError("--expires must be 1, 3, 7, 14, 30, 60, 90, 180 or 365 (days), or 0 to keep the file.");
  }
  if (options.clipboard && files.length > 0) throw new UsageError("Pass files or --clipboard, not both.");
  if (!options.clipboard && files.length === 0) throw new UsageError("Name at least one file to upload, or use --clipboard.");
  if (options.folder !== undefined && expires) throw new UsageError("--folder and --expires can't be combined.");
  if (options.clipboard && options.folder !== undefined) throw new UsageError("--folder only works with files.");
  if (options.clipboard && options.name !== undefined) throw new UsageError("--name only works with files.");
  if (options.name !== undefined && files.length !== 1) throw new UsageError("--name works with one file at a time.");
  if (options.qr && options.json) throw new UsageError("--qr and --json can't be combined.");
  if (options.png !== undefined) throw new UsageError("--png only works with aktar qr.");
  if (options.short && options["no-short"]) throw new UsageError("--short and --no-short can't be combined.");
  const short = options.short ? true : options["no-short"] ? false : undefined;
  const filename = options.name === undefined ? undefined : uploadName(options.name, files[0]);
  const downloads = downloadLimit(options.downloads);
  if (downloads !== undefined) {
    if (options.clipboard) throw new UsageError("--downloads only works with files.");
    if (options.folder !== undefined || expires) throw new UsageError("--downloads can't be combined with --folder or --expires.");
    if (short) throw new UsageError("Links with a download limit get no short link.");
    if (options.page) throw new UsageError("Uploads with a download limit get no share page.");
  }
  if (options.page && format !== "url") throw new UsageError("--page prints the page's link, so --format doesn't apply.");
  if (options.page && short) throw new UsageError("--short makes a link to the file, so it can't be combined with --page.");

  // Check the files before uploading anything, so a typo doesn't leave half a batch uploaded.
  for (const file of files) {
    await access(file).catch(() => {
      throw new UsageError(`No such file: ${file}`);
    });
  }

  const aktar = await client(options, io);
  const destination = options.destination ? await findDestination(aktar, options.destination) : undefined;
  if (destination && expires && !supports(destination, "expiryRules")) throw new UsageError(noExpiryMessage(destination));
  if (destination && downloads !== undefined && !destination.edge) throw new UsageError(noEdgeMessage(destination));
  if (destination && options.folder !== undefined && !supports(destination, "folders")) {
    throw new UsageError(`${keylessMessage(destination)}, so --folder doesn't work with it.`);
  }
  const destinationId = destination?.id;

  if (options.clipboard) {
    const uploaded = await aktar.uploadClipboard({ destinationId, expires, short });
    if (options.page) await addPage(aktar, uploaded);
    if (options.json) out(JSON.stringify([uploaded], null, 2));
    else show(uploaded, "clipboard", format, options, io, out, err);
    return (uploaded as PagedUpload).sharePageError ? EXIT.failed : EXIT.ok;
  }

  const showProgress = !options.json && Boolean(io.stderr.isTTY);
  const paint = painter(io, io.stderr);
  if (showProgress) {
    // What's about to happen, on stderr only: stdout stays the links.
    const target = destination ?? (await selectedDestination(aktar).catch(() => null));
    const bytes = (await Promise.all(files.map((file) => stat(file).then((info) => info.size, () => 0)))).reduce((a, b) => a + b, 0);
    const what = files.length === 1 ? `${plain(path.basename(files[0]))}  ${size(bytes)}` : `${files.length} files · ${size(bytes)}`;
    const where = target?.name ? ` → ${plain(target.name)}${target.providerName ? ` (${plain(target.providerName)})` : ""}` : "";
    io.stderr.write(`${paint.accent("↑")} ${what}${paint.dim(where)}\n`);
  }
  const uploaded: Upload[] = [];
  let failures = 0;
  // Several upload at once, but one bar is shown: the first file's that isn't done.
  const fractions = new Map<number, number>();
  let current = 0;
  const showBar = () => {
    const fraction = fractions.get(current);
    if (showProgress && fraction !== undefined) io.stderr.write(`\r${progressBar(fraction, paint)}  ${plain(path.basename(files[current]))}`);
  };
  await runInOrder(files, {
    limit: UPLOADS_AT_ONCE,
    group: nameGroup,
    // Can't reach Aktar at all: the rest would fail the same way.
    isFatal: (error) => error instanceof AktarError && error.kind !== "request-failed" && error.kind !== "conflict",
    work: async (file, index) => {
      const result = await aktar.uploadFile(file, {
        filename,
        destinationId,
        prefix: options.folder,
        expires,
        short,
        downloads,
        onProgress: showProgress
          ? (fraction) => {
              fractions.set(index, fraction);
              if (index === current) showBar();
            }
          : undefined,
      });
      if (options.page) await addPage(aktar, result);
      return result;
    },
    // Printed in the order given, each as soon as the ones before it are done.
    done: (outcome, file, index) => {
      if (showProgress) io.stderr.write("\r\u001b[2K");
      if ("result" in outcome) {
        if ((outcome.result as PagedUpload).sharePageError) failures += 1;
        uploaded.push(outcome.result);
        if (!options.json) show(outcome.result, file, format, options, io, out, err);
      } else {
        failures += 1;
        const message = plain((outcome.error as Error).message);
        if (showProgress) io.stderr.write(`${paint.warn("!")} ${plain(path.basename(file))}  ${paint.dim(message)}\n`);
        else err(`aktar: ${file}: ${message}`);
      }
      current = index + 1;
      showBar();
    },
  }).catch((error: unknown) => {
    if (showProgress) io.stderr.write("\r\u001b[2K");
    throw error;
  });
  if (options.json) out(JSON.stringify(uploaded, null, 2));
  return failures > 0 ? EXIT.failed : EXIT.ok;
}

// MARK: - replace

/**
 * `target` is an upload ID or a link from history (replaced through that
 * entry, so history follows), or otherwise a key in the bucket of `-d` (the
 * selected destination when left out).
 */
async function replace(args: string[], options: Options, io: IO, out: (t: string) => void) {
  if (args.length !== 2 || !args[0] || !args[1]) throw new UsageError("Pass what to replace and the new file: aktar replace <target> <file>.");
  if (options.folder !== undefined || options.expires !== undefined || options.name !== undefined || options.clipboard) {
    throw new UsageError("aktar replace keeps the key, so --folder, --expires, --name and --clipboard don't apply.");
  }
  if (options.short || options["no-short"]) throw new UsageError("--short and --no-short only work with aktar upload. Use aktar short for a short link.");
  if (options.qr && options.json) throw new UsageError("--qr and --json can't be combined.");
  const format = (options.format ?? "url") as OutputFormat;
  if (!FORMATS.includes(format)) throw new UsageError(`--format must be one of ${FORMATS.join(", ")}.`);
  const [target, file] = args;
  await access(file).catch(() => {
    throw new UsageError(`No such file: ${file}`);
  });

  const aktar = await client(options, io);
  const showProgress = !options.json && Boolean(io.stderr.isTTY);
  const paint = painter(io, io.stderr);
  const onProgress = showProgress ? (fraction: number) => io.stderr.write(`\r${progressBar(fraction, paint)}  ${plain(path.basename(file))}`) : undefined;
  let replaced: Upload;
  try {
    if (UPLOAD_ID.test(target) || /^https?:\/\//i.test(target)) {
      const match = await findUpload(aktar, target);
      if (!match) {
        throw new UsageError(
          UPLOAD_ID.test(target)
            ? `No upload with ID ${target} in Aktar's history.`
            : `No upload with that link in Aktar's history. Pass its key with -d <destination> instead.`,
        );
      }
      if (!isOnThisDevice(match)) throw new UsageError(NOT_ON_THIS_DEVICE_MESSAGE);
      const destination = (await aktar.destinations()).find((candidate) => candidate.id === match.destinationId);
      if (destination && !supports(destination, "replace")) throw new UsageError(noReplaceMessage(destination));
      replaced = await aktar.replaceUpload(match.id, file, onProgress);
    } else {
      const destination = options.destination
        ? await findDestination(aktar, options.destination)
        : await selectedDestination(aktar);
      if (destination && !supports(destination, "replace")) throw new UsageError(noReplaceMessage(destination));
      const destinationId = destination?.id;
      if (!destinationId) throw new UsageError("Aktar has no destination yet.");
      replaced = await aktar.replaceObject(destinationId, target.replace(/^\/+/, ""), file, onProgress);
    }
  } finally {
    if (showProgress) io.stderr.write("\r\u001b[2K");
  }
  if (options.json) out(JSON.stringify(replaced, null, 2));
  else show({ ...replaced, reused: false }, file, format, options, io, out, () => {});
  return EXIT.ok;
}

/** An upload in history by its ID, link or short link (the newest 1000). */
async function findUpload(aktar: Client, target: string): Promise<Upload | undefined> {
  const uploads = await aktar.uploads({ limit: 1000 });
  if (UPLOAD_ID.test(target)) return uploads.find((upload) => upload.id.toLowerCase() === target.toLowerCase());
  return uploads.find((upload) => upload.url === target || upload.shortUrl === target);
}

/** The name to upload `file` under: `--name` without slashes, with the file's extension unless it has one. */
function uploadName(wanted: string, file: string): string {
  const name = wanted.replace(/[/\\]/g, "").trim();
  if (!name) throw new UsageError("--name needs a name.");
  return path.extname(name) ? name : `${name}${path.extname(file)}`;
}

/** One upload in text mode: notes on stderr, so stdout stays just the links (and QR codes, if asked). */
/** An upload made with `--page`: its share page's link, or why there's none. The file is up either way. */
type PagedUpload = Upload & { sharePageUrl?: string; sharePageError?: string };

async function addPage(aktar: Client, upload: PagedUpload) {
  try {
    upload.sharePageUrl = (await aktar.createSharePage(upload.id)).url;
  } catch (error) {
    upload.sharePageError = (error as Error).message;
  }
}

function show(
  upload: PagedUpload,
  label: string,
  format: OutputFormat,
  options: Options,
  io: IO,
  out: (t: string) => void,
  err: (t: string) => void,
) {
  if (upload.reused) err(`aktar: ${label}: already uploaded, reused the existing link`);
  if (upload.shortLinkError) err(`aktar: ${label}: couldn't make a short link, printed the original link: ${plain(upload.shortLinkError)}`);
  if (upload.sharePageError) err(`aktar: ${label}: uploaded, but its share page couldn't be made, printed the file's link: ${plain(upload.sharePageError)}`);
  if (upload.sharePageUrl) {
    out(plain(upload.sharePageUrl));
    if (options.qr) printQR(upload.sharePageUrl, label, io, out, err);
    return;
  }
  // The app's formats already have the short link, when there's one. A custom one may span lines.
  out(plain(upload.formats?.[format] ?? upload.shortUrl ?? upload.url, { lines: true }));
  // Always the link itself: a phone can't open Markdown or HTML.
  if (options.qr) printQR(upload.shortUrl ?? upload.url, label, io, out, err);
}

function printQR(link: string, label: string, io: IO, out: (t: string) => void, err: (t: string) => void) {
  try {
    out(qrText(encodeQR(link), { color: useColor(io) }));
  } catch (error) {
    err(`aktar: ${label}: ${(error as Error).message}`);
  }
}

const useColor = (io: IO) => Boolean(io.stdout.isTTY) && !io.env.NO_COLOR;

/** "1.2 MB". */
const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.round(bytes / 1e3)} KB`);

type Paint = Record<"accent" | "ok" | "warn" | "dim", (text: string) => string>;

/** ANSI colors for `stream` when it's a terminal and NO_COLOR isn't set; plain text otherwise. */
export function painter(io: IO, stream: NodeJS.WritableStream & { isTTY?: boolean }): Paint {
  const on = Boolean(stream.isTTY) && !io.env.NO_COLOR;
  const wrap = (code: string) => (text: string) => (on ? `\u001b[${code}m${text}\u001b[0m` : text);
  return { accent: wrap("34"), ok: wrap("32"), warn: wrap("33"), dim: wrap("2") };
}

/** "━━━━━━━━━━━━──────── 58%": a 20-wide bar, colored when the terminal takes it. */
export function progressBar(fraction: number, paint: Paint): string {
  const part = Math.min(1, Math.max(0, fraction));
  const filled = Math.round(part * 20);
  return `${paint.accent("━".repeat(filled))}${paint.dim("━".repeat(20 - filled))} ${String(Math.round(part * 100)).padStart(3)}%`;
}

/**
 * Text from the app (file names, keys, links, errors) without control
 * characters, so a crafted name can't send escape sequences to the
 * terminal. `lines` keeps line breaks and tabs.
 */
export function plain(text: string, { lines = false } = {}): string {
  return text.replace(lines ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g : /[\u0000-\u001f\u007f-\u009f]/g, "?");
}

/** `--downloads`: a whole number from 1 to 100, or undefined when left out. */
function downloadLimit(value: string | undefined) {
  if (value === undefined) return undefined;
  const downloads = Number(value);
  if (!Number.isInteger(downloads) || downloads < 1 || downloads > 100) throw new UsageError("--downloads must be a whole number from 1 to 100.");
  return downloads;
}

/** Why a download limit or a long link doesn't work on a destination. */
function noEdgeMessage(destination: Destination) {
  return `"${destination.name}" has no Aktar Edge. Set it up in Aktar's settings for the destination first.`;
}

/** Why --expires doesn't apply to a destination whose kind has no Delete after. */
function noExpiryMessage(destination: Destination) {
  return `"${destination.name}" is ${aDestinationKind(destination)}, which can't delete files after a while, so --expires doesn't work with it.`;
}

/** The start of why a key or folder doesn't apply to a destination whose server names its files (a custom uploader). */
function keylessMessage(destination: Pick<Destination, "name" | "kind"> & Partial<Destination>) {
  return `"${destination.name}" is ${aDestinationKind(destination)}: its server names its files and has no keys or folders`;
}

/** Why a destination's files can't be replaced: upload the new file instead. */
function noReplaceMessage(destination: Pick<Destination, "name" | "kind"> & Partial<Destination>) {
  return `${keylessMessage(destination)}, so its files can't be replaced. Upload the new file instead; it gets a new link.`;
}

/** The destination selected in Aktar, or null when there's none. One missing from the list is left to the app (kind "s3"). */
async function selectedDestination(aktar: Client): Promise<(Pick<Destination, "id" | "name" | "kind"> & Partial<Destination>) | null> {
  const [{ defaultDestinationId: selected }, all] = await Promise.all([aktar.status(), aktar.destinations()]);
  if (!selected) return null;
  return all.find((destination) => destination.id === selected) ?? { id: selected, name: "", kind: "s3" };
}

async function findDestination(aktar: Client, wanted: string): Promise<Destination> {
  const all = await aktar.destinations();
  const match =
    all.find((destination) => destination.id.toLowerCase() === wanted.toLowerCase()) ??
    all.find((destination) => destination.name.toLowerCase() === wanted.toLowerCase());
  if (!match) {
    const names = all.map((destination) => `"${destination.name}"`).join(", ");
    throw new UsageError(`No destination named "${wanted}". Aktar has: ${names || "none yet"}.`);
  }
  return match;
}

// MARK: - short

/** Makes a short link for an upload in history (or shows the one it has) and prints it. */
async function short(args: string[], options: Options, io: IO, out: (t: string) => void) {
  if (args.length !== 1 || !args[0]) throw new UsageError("Pass an upload ID or link from history: aktar short <upload-id|link>.");
  if (options.qr && options.json) throw new UsageError("--qr and --json can't be combined.");
  const [target] = args;
  if (!UPLOAD_ID.test(target) && !/^https?:\/\//i.test(target)) {
    throw new UsageError("Pass an upload ID or link from aktar history.");
  }
  const aktar = await client(options, io);
  const match = await findUpload(aktar, target);
  if (!match) {
    throw new UsageError(UPLOAD_ID.test(target) ? `No upload with ID ${target} in Aktar's history.` : "No upload with that link in Aktar's history.");
  }
  let created;
  try {
    created = await aktar.createShortLink(match.id);
  } catch (error) {
    if (error instanceof AktarError && error.status === 404 && /^Not found/i.test(error.message)) {
      throw new Error("This Aktar version doesn't make short links yet. Update Aktar and try again.");
    }
    throw error;
  }
  const { shortLink } = created;
  if (options.json) {
    out(JSON.stringify(shortLink, null, 2));
    return EXIT.ok;
  }
  out(plain(shortLink.shortUrl));
  if (options.qr) out(qrText(encodeQR(shortLink.shortUrl), { color: useColor(io) }));
  return EXIT.ok;
}

// MARK: - mcp

/** Serves MCP on stdin/stdout until the agent closes it; nothing else may write to stdout meanwhile. */
async function mcp(args: string[], options: Options, io: IO) {
  if (args.length > 0) throw new UsageError("aktar mcp takes no arguments.");
  const port = parsePort(options.port);
  if (Number.isNaN(port)) throw new UsageError("--port must be a number between 1 and 65535.");
  const given = options.root ?? [];
  if (given.some((root) => !root.trim())) throw new UsageError("--root needs a folder.");
  if (options["read-only"] && options["allow-delete"]) throw new UsageError("--read-only and --allow-delete can't be combined.");
  if (options["read-only"] && options["allow-replace"]) throw new UsageError("--read-only and --allow-replace can't be combined.");
  const maxLinkMinutes = options["max-link-minutes"] === undefined ? DEFAULT_MAX_LINK_MINUTES : Number(options["max-link-minutes"]);
  if (!Number.isInteger(maxLinkMinutes) || maxLinkMinutes < 1 || maxLinkMinutes > MAX_LINK_MINUTES) {
    throw new UsageError(`--max-link-minutes must be a whole number from 1 to ${MAX_LINK_MINUTES} (1 year).`);
  }
  if (options.log !== undefined && !options.log.trim()) throw new UsageError("--log needs a file name.");
  const cwd = await realpath(process.cwd()).catch(() => process.cwd());
  const home = await realpath(os.homedir()).catch(() => os.homedir());
  const { roots, explicitRoots } = mcpRoots(given, cwd, home);
  for (const root of roots) {
    await access(root).catch(() => {
      throw new UsageError(`No such folder: ${root}`);
    });
  }
  await serveMCP(io, {
    version: VERSION,
    port,
    roots,
    explicitRoots,
    readOnly: Boolean(options["read-only"]),
    allowDelete: Boolean(options["allow-delete"]),
    allowReplace: Boolean(options["allow-replace"]),
    maxLinkMinutes,
    log: options.log === undefined ? undefined : path.resolve(options.log),
  });
  return EXIT.ok;
}

// MARK: - qr

async function qr(args: string[], options: Options, io: IO, out: (t: string) => void) {
  if (args.length !== 1 || !args[0]) throw new UsageError("Pass one link, text or upload ID to aktar qr (quote text with spaces).");
  if (options.png !== undefined && !options.png.trim()) throw new UsageError("--png needs a file name.");
  let text = args[0];
  if (UPLOAD_ID.test(text)) {
    // Looks like an upload ID: show that upload's link.
    const uploads = await (await client(options, io)).uploads({ limit: 1000 });
    const match = uploads.find((upload) => upload.id.toLowerCase() === text.toLowerCase());
    if (!match) throw new Error(`No upload with ID ${text} in Aktar's history.`);
    text = match.shortUrl ?? match.url;
    if (options.png === undefined) out(plain(text));
  }
  const code = encodeQR(text);
  if (options.png !== undefined) {
    await writeFile(options.png, qrPNG(code));
    out(`Saved to ${options.png}`);
  } else {
    out(qrText(code, { color: useColor(io) }));
  }
  return EXIT.ok;
}

// MARK: - login

async function login(options: Options, io: IO, out: (t: string) => void, err: (t: string) => void) {
  const port = parsePort(options.port);
  if (Number.isNaN(port)) throw new UsageError("--port must be a number between 1 and 65535.");
  let token = options.token?.trim();
  if (token) {
    err("aktar: warning: a token on the command line can be seen by other programs (ps) and stays in your shell history. Next time, run aktar login without --token and paste it, or pipe it in.");
  } else {
    if (io.stdin.isTTY) {
      err("Copy the token from Aktar: Settings > Integrations (turn on Allow local connections first).");
      token = (await promptHidden("Token: ", io)).trim();
    } else {
      token = (await readAll(io.stdin)).trim();
    }
  }
  if (!token) throw new UsageError("No token given.");

  const connection = { token, port: port ?? DEFAULT_PORT };
  // Check it before saving, so a typo doesn't get stored.
  const info = await new Client(connection).status();
  const file = await saveConnection(connection, io.env);
  out(`Connected to ${plain(info.app)} ${plain(info.version)}. Saved to ${file}`);
  return EXIT.ok;
}

function promptHidden(question: string, io: IO): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: io.stdin, output: io.stderr, terminal: true });
    // Keep the token off the screen: print the question, swallow the echo.
    const output = rl as unknown as { _writeToOutput: (text: string) => void };
    io.stderr.write(question);
    output._writeToOutput = () => {};
    rl.question("", (answer) => {
      rl.close();
      io.stderr.write("\n");
      resolve(answer);
    });
  });
}

async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8");
}

// MARK: - status, destinations, history

async function status(options: Options, io: IO, out: (t: string) => void) {
  const aktar = await client(options, io);
  const [info, all] = await Promise.all([aktar.status(), aktar.destinations()]);
  if (options.json) {
    out(JSON.stringify({ ...info, port: aktar.connection.port }, null, 2));
    return EXIT.ok;
  }
  const selected = all.find((destination) => destination.id === info.defaultDestinationId);
  out(`${plain(info.app)} ${plain(info.version)} (build ${plain(info.build)}) on port ${aktar.connection.port}`);
  out(`Destination: ${selected ? plain(`${selected.name} (${[selected.providerName, selected.bucket].filter(Boolean).join(", ")})`) : "none"}`);
  out(`Config: ${configPath(io.env)}`);
  return EXIT.ok;
}

/** `aktar tokens`: the app's tokens (no secrets), with a * on the one this CLI uses. */
async function tokens(options: Options, io: IO, out: (t: string) => void) {
  const aktar = await client(options, io);
  const all = await aktar.tokens();
  const mine = tokenId(aktar.connection.token);
  if (options.json) {
    out(JSON.stringify(all.map((token) => ({ ...token, current: token.id === mine })), null, 2));
    return EXIT.ok;
  }
  if (all.length === 0) out("No tokens.");
  for (const token of all) {
    const access = token.access === "read" ? "read only" : token.access === "full" ? "full access" : token.access;
    const used = token.lastUsedAt ? `last used ${token.lastUsedAt.slice(0, 10)}` : "never used";
    const name = token.isDefault ? `${token.name} (default)` : token.name;
    out(plain(`${token.id === mine ? "*" : " "} ${name}  ${access}  ${used}  ${token.id.slice(0, 8)}`));
  }
  return EXIT.ok;
}

async function destinations(options: Options, io: IO, out: (t: string) => void) {
  const all = await (await client(options, io)).destinations();
  if (options.json) {
    out(JSON.stringify(all, null, 2));
    return EXIT.ok;
  }
  if (all.length === 0) out("No destinations yet. Add one in Aktar's Settings.");
  for (const destination of all) {
    // WebDAV destinations and custom uploaders (kind http) have no bucket; SFTP ones keep their base folder there.
    const where = destination.bucket || "-";
    const edge = destination.edge ? `  edge ${destination.edge.version}` : "";
    out(plain(`${destination.isDefault ? "*" : " "} ${destination.name}  ${destination.kind}  ${destination.providerName}  ${where}  ${destination.id}${edge}`));
  }
  return EXIT.ok;
}

async function history(args: string[], options: Options, io: IO, out: (t: string) => void) {
  const limit = options.limit === undefined ? 20 : Number(options.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new UsageError("--limit must be a positive number.");
  const tags = (options.tag ?? []).map((name) => name.trim());
  if (tags.some((name) => !name)) throw new UsageError("--tag needs a tag name.");
  const aktar = await client(options, io);
  const destinationId = options.destination ? (await findDestination(aktar, options.destination)).id : undefined;
  // Older apps ignore tag and starred, so the search syntax says the same: they match nothing there rather than everything.
  const filters = [...tags.map((name) => `tag:${quoted(name)}`), ...(options.starred ? ["is:starred"] : [])];
  const query = [...args, ...filters].join(" ") || undefined;
  const uploads = await aktar.uploads({ query, destinationId, limit, tag: tags.length > 0 ? tags : undefined, starred: options.starred });
  if (options.json) {
    out(JSON.stringify(uploads, null, 2));
    return EXIT.ok;
  }
  if (uploads.length === 0) out("No uploads found.");
  for (const upload of uploads) out(plain(historyLine(upload)));
  return EXIT.ok;
}

/** `aktar views <upload>`: what Aktar Edge counted for an upload from history. */
async function views(args: string[], options: Options, io: IO, out: (t: string) => void) {
  if (args.length !== 1) throw new UsageError("Pass one upload ID or link from aktar history: aktar views <upload-id|link>.");
  const aktar = await client(options, io);
  const match = await libraryTarget(aktar, args[0], "aktar views <upload-id|link>");
  const counts = await aktar.views(match.id);
  if (options.json) {
    out(JSON.stringify(counts, null, 2));
    return EXIT.ok;
  }
  out(plain(`${match.filename}  ${count(counts.views, "view")}, ${count(counts.downloads, "download")}`));
  out(counts.firstViewedAt ? `First viewed ${counts.firstViewedAt.replace("T", " ").replace(/\.\d+/, "").replace("Z", " UTC")}` : "Not viewed yet.");
  out("Includes your own visits.");
  return EXIT.ok;
}

// MARK: - link

/** Presigned links end after 7 days at most; longer ones come from Aktar Edge. */
const PRESIGNED_MAX_SECONDS = 7 * 24 * 3600;

async function link(args: string[], options: Options, io: IO, out: (t: string) => void) {
  const usage = "aktar link <upload-id|link> --downloads <n> | --expires <time>";
  if (args.length !== 1) throw new UsageError(`Pass one upload ID or link from aktar history: ${usage}.`);
  const downloads = downloadLimit(options.downloads);
  if (downloads !== undefined && options.expires !== undefined) throw new UsageError("Pass --downloads or --expires, not both.");
  if (downloads === undefined && options.expires === undefined) throw new UsageError(`Say how many downloads or how long the link works: ${usage}.`);
  const seconds = options.expires === undefined ? undefined : linkSeconds(options.expires, new Date());
  const aktar = await client(options, io);
  const match = await libraryTarget(aktar, args[0], usage);
  if (downloads !== undefined) {
    const { url } = await aktar.limitedLink(match.id, downloads);
    out(options.json ? JSON.stringify({ url, downloads }, null, 2) : url);
    return EXIT.ok;
  }
  const destination = (await aktar.destinations()).find((candidate) => candidate.id === match.destinationId);
  if (!destination) throw new UsageError(`${match.filename}'s destination isn't on this device.`);
  if (!supports(destination, "temporaryLinks")) {
    throw new UsageError(`"${destination.name}" is ${aDestinationKind(destination)}, which can't make temporary links.`);
  }
  if (seconds! > PRESIGNED_MAX_SECONDS && !destination.edge) {
    throw new UsageError(`Links over 7 days need Aktar Edge. ${noEdgeMessage(destination)}`);
  }
  const created = await aktar.temporaryLink(destination.id, match.objectKey, seconds!);
  if (options.json) out(JSON.stringify(created, null, 2));
  else out(created.url);
  return EXIT.ok;
}

/**
 * `--expires` for aktar link, in seconds from `now`: 30m, 12h, 7d, 30d, 1y
 * (a number alone is days), or a date (YYYY-MM-DD), which lasts to 23:59:59
 * local time that day. One minute to the end of 2100.
 */
export function linkSeconds(value: string, now: Date) {
  const message = "--expires must be like 30m, 12h, 7d, 30d or 1y, or a date (YYYY-MM-DD).";
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  let seconds: number;
  if (date) {
    const [year, month, day] = date.slice(1).map(Number);
    const end = new Date(year, month - 1, day, 23, 59, 59);
    if (end.getFullYear() !== year || end.getMonth() !== month - 1 || end.getDate() !== day) throw new UsageError(message);
    seconds = Math.floor((end.getTime() - now.getTime()) / 1000);
    if (seconds <= 0) throw new UsageError("--expires is a date in the past.");
  } else {
    const match = /^(\d+)(m|h|d|y)?$/.exec(value);
    if (!match) throw new UsageError(message);
    const unit = { m: 60, h: 3600, d: 86400, y: 365 * 86400 }[(match[2] ?? "d") as "m" | "h" | "d" | "y"];
    seconds = Number(match[1]) * unit;
    if (seconds < 60) throw new UsageError("--expires must be at least a minute.");
  }
  if (now.getTime() + seconds * 1000 > new Date(2100, 11, 31, 23, 59, 59).getTime()) throw new UsageError("--expires can't go past 2100.");
  return seconds;
}

/** `aktar comments <upload>`: an upload's share page reactions and comments from Aktar Edge; --on, --off, --delete. */
async function comments(args: string[], options: Options, io: IO, out: (t: string) => void) {
  const usage = "aktar comments <upload-id|link> [--on | --off | --delete <comment-id>]";
  if (args.length !== 1) throw new UsageError(`Pass one upload ID or link from aktar history: ${usage}.`);
  const actions = [options.on, options.off, options.delete !== undefined].filter(Boolean).length;
  if (actions > 1) throw new UsageError("Pass one of --on, --off and --delete.");
  if (options.delete !== undefined && !/^\d+$/.test(options.delete.trim())) {
    throw new UsageError("--delete needs a comment ID from aktar comments (a number).");
  }
  const aktar = await client(options, io);
  const match = await libraryTarget(aktar, args[0], usage);
  if (options.delete !== undefined) {
    const deleted = await aktar.deleteComment(match.id, options.delete.trim());
    out(options.json ? JSON.stringify(deleted, null, 2) : `Deleted comment ${options.delete.trim()}.`);
    return EXIT.ok;
  }
  const answer = options.on || options.off ? await aktar.setComments(match.id, Boolean(options.on)) : await aktar.comments(match.id);
  if (options.json) {
    out(JSON.stringify(answer, null, 2));
    return EXIT.ok;
  }
  out(plain(`${match.filename}  comments and reactions ${answer.enabled ? "on" : "off"}`));
  out(answer.turnstile ? "Comments are checked by Turnstile." : "Comments are checked by rate limits only.");
  const reactions = Object.entries(answer.reactions ?? {}).filter(([, n]) => n > 0);
  out(reactions.length ? `Reactions: ${reactions.map(([emoji, n]) => `${emoji} ${n}`).join("  ")}` : "No reactions yet.");
  const list = answer.comments ?? [];
  if (list.length === 0) {
    out("No comments yet.");
    return EXIT.ok;
  }
  for (const comment of list) {
    const when = String(comment.at).replace("T", " ").replace(/\.\d+/, "").replace("Z", " UTC");
    out(plain(`${comment.id}  ${String(comment.name ?? "").trim() || "Anonymous"}  ${when}`));
    for (const line of String(comment.body).split(/\r?\n/)) out(plain(`  ${line}`));
  }
  return EXIT.ok;
}

/** A search term's value, quoted when it has a space. */
function quoted(value: string) {
  return /[\s"]/.test(value) ? `"${value.replace(/"/g, "")}"` : value;
}

/** One upload in `aktar history`: date, star, name, link, short link, tags, and where it came from. */
function historyLine(upload: Upload) {
  const parts = [upload.createdAt.slice(0, 10), `${upload.starred ? "* " : ""}${upload.filename}`, upload.url];
  if (upload.shortUrl) parts.push(upload.shortUrl);
  if (upload.tags && upload.tags.length > 0) parts.push(upload.tags.map((name) => `#${name.replace(/\s+/g, "-")}`).join(" "));
  if (!isOnThisDevice(upload)) parts.push(`(from ${upload.origin || "another device"}, not on this device)`);
  else if (upload.origin) parts.push(`(from ${upload.origin})`);
  return parts.join("  ");
}

// MARK: - tag, star

/** The upload a tag or star command is about, by its ID, link or short link. */
async function libraryTarget(aktar: Client, target: string | undefined, usage: string) {
  if (!target || (!UPLOAD_ID.test(target) && !/^https?:\/\//i.test(target))) throw new UsageError(`Pass an upload ID or link from aktar history: ${usage}.`);
  const match = await findUpload(aktar, target);
  if (!match) {
    throw new UsageError(UPLOAD_ID.test(target) ? `No upload with ID ${target} in Aktar's history.` : "No upload with that link in Aktar's history.");
  }
  return match;
}

/** `aktar tag <upload> <tag>...` adds tags (new names become tags), `aktar untag` removes them. */
async function tag(command: string, args: string[], options: Options, io: IO, out: (t: string) => void) {
  const usage = `aktar ${command} <upload-id|link> <tag>...`;
  const [target, ...names] = args;
  const tags = names.map((name) => name.trim()).filter(Boolean);
  if (tags.length === 0) throw new UsageError(`Name at least one tag: ${usage}.`);
  const aktar = await client(options, io);
  const match = await libraryTarget(aktar, target, usage);
  const updated = await aktar.updateUpload(match.id, command === "tag" ? { addTags: tags } : { removeTags: tags });
  if (options.json) out(JSON.stringify(updated, null, 2));
  else out(plain(`${updated.filename}: ${updated.tags && updated.tags.length > 0 ? updated.tags.map((name) => `#${name.replace(/\s+/g, "-")}`).join(" ") : "no tags"}`));
  return EXIT.ok;
}

/** `aktar star <upload>` stars it, `aktar unstar` takes the star off. */
async function star(command: string, args: string[], options: Options, io: IO, out: (t: string) => void) {
  const usage = `aktar ${command} <upload-id|link>`;
  if (args.length !== 1) throw new UsageError(`Pass one upload: ${usage}.`);
  const aktar = await client(options, io);
  const match = await libraryTarget(aktar, args[0], usage);
  const updated = await aktar.updateUpload(match.id, { starred: command === "star" });
  if (options.json) out(JSON.stringify(updated, null, 2));
  else out(plain(`${updated.filename}: ${updated.starred ? "starred" : "not starred"}`));
  return EXIT.ok;
}

// MARK: - capture, record, ocr, gallery, page, request, stats

/** A whole number from a flag, or a usage error naming it. */
function integerFlag(value: string | undefined, flag: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new UsageError(`${flag} must be a whole number from ${min} to ${max}.`);
  return number;
}

function captureTarget(options: Options) {
  if (options.display !== undefined && options.window !== undefined) throw new UsageError("Pass --display or --window, not both.");
  return { display: integerFlag(options.display, "--display", 1, 16), windowTitle: options.window };
}

/** "Screenshot 2026-12-09 at 14.05.33.png", like the app's own names. */
export function screenshotName(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `Screenshot ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} at ${pad(date.getHours())}.${pad(date.getMinutes())}.${pad(date.getSeconds())}.png`;
}

async function capture(options: Options, io: IO, out: (t: string) => void, err: (t: string) => void) {
  const target = captureTarget(options);
  if (options.upload && options.output) throw new UsageError("--upload and --output can't be combined.");
  const aktar = await client(options, io);
  if (options.upload) {
    const uploaded = await aktar.capture({ ...target, upload: true });
    if (options.json) out(JSON.stringify(uploaded, null, 2));
    else show(uploaded, "screenshot", "url", options, io, out, err);
    return EXIT.ok;
  }
  const png = await aktar.capture(target);
  const file = path.resolve(options.output ?? screenshotName());
  await writeFile(file, png, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => {
    throw new AktarError("request-failed", error.code === "EEXIST" ? `${file} already exists.` : error.message);
  });
  if (options.json) out(JSON.stringify({ file }, null, 2));
  else out(file);
  return EXIT.ok;
}

async function record(args: string[], options: Options, io: IO, out: (t: string) => void, err: (t: string) => void) {
  const [action, ...rest] = args;
  if (rest.length > 0 || !["start", "stop", "status"].includes(action ?? "")) throw new UsageError("Use aktar record start, stop or status.");
  const aktar = await client(options, io);
  if (action === "start") {
    if (options.audio && options["no-audio"]) throw new UsageError("Pass --audio or --no-audio, not both.");
    const recording = await aktar.startRecording({
      ...captureTarget(options),
      audio: options.audio ? true : options["no-audio"] ? false : undefined,
      maxSeconds: integerFlag(options["max-seconds"], "--max-seconds", 1, 600),
    });
    if (options.json) out(JSON.stringify(recording, null, 2));
    else out(`Recording; it stops by itself after ${recording.maxSeconds ?? 60} seconds. Run aktar record stop to upload it.`);
    return EXIT.ok;
  }
  if (action === "stop") {
    if (!options.json && io.stderr.isTTY) err("aktar: stopping and uploading the recording...");
    const uploaded = await aktar.stopRecording();
    if (options.json) out(JSON.stringify(uploaded, null, 2));
    else show(uploaded, "recording", "url", options, io, out, err);
    return EXIT.ok;
  }
  const recording = await aktar.recording();
  if (options.json) out(JSON.stringify(recording, null, 2));
  else out(recording ? `${recording.state}, ${Math.round(recording.elapsedSeconds)} s` : "Not recording.");
  return EXIT.ok;
}

async function ocr(args: string[], options: Options, io: IO, out: (t: string) => void) {
  if (args.length !== 1) throw new UsageError("aktar ocr takes one image file.");
  const file = path.resolve(args[0]);
  await access(file).catch(() => {
    throw new UsageError(`No such file: ${args[0]}`);
  });
  const result = await (await client(options, io)).recognizeText(file);
  out(options.json ? JSON.stringify(result, null, 2) : plain(result.text, { lines: true }));
  return EXIT.ok;
}

async function gallery(args: string[], options: Options, io: IO, out: (t: string) => void) {
  if (args.length === 0) throw new UsageError("aktar gallery takes uploads from history: their IDs or links.");
  const aktar = await client(options, io);
  const ids: string[] = [];
  for (const target of args) {
    const found = await findUpload(aktar, target);
    if (!found) throw new UsageError(`No upload in history matches ${target}.`);
    ids.push(found.id);
  }
  const made = await aktar.createGallery(ids, options.title);
  out(options.json ? JSON.stringify(made, null, 2) : plain(made.url));
  return EXIT.ok;
}

async function page(args: string[], options: Options, io: IO, out: (t: string) => void) {
  if (args.length !== 1) throw new UsageError("aktar page takes one upload from history: its ID or link.");
  const aktar = await client(options, io);
  const found = await findUpload(aktar, args[0]);
  if (!found) throw new UsageError(`No upload in history matches ${args[0]}.`);
  const made = await aktar.createSharePage(found.id);
  out(options.json ? JSON.stringify(made, null, 2) : plain(made.url));
  return EXIT.ok;
}

async function request(options: Options, io: IO, out: (t: string) => void) {
  const aktar = await client(options, io);
  const destination = options.destination ? await findDestination(aktar, options.destination) : undefined;
  const hours = integerFlag(options.hours, "--hours", 1, 168);
  const megabytes = integerFlag(options["max-mb"], "--max-mb", 1, 5000);
  const made = await aktar.createFileRequest({
    destinationId: destination?.id,
    title: options.title,
    note: options.note,
    expiresIn: hours === undefined ? undefined : hours * 3600,
    maxFiles: integerFlag(options["max-files"], "--max-files", 1, 20),
    maxBytes: megabytes === undefined ? undefined : megabytes * 1_000_000,
  });
  out(options.json ? JSON.stringify(made, null, 2) : plain(made.url));
  return EXIT.ok;
}

async function stats(options: Options, io: IO, out: (t: string) => void) {
  const days = integerFlag(options.days, "--days", 1, 3650) ?? 30;
  const result = await (await client(options, io)).stats(days);
  if (options.json) {
    out(JSON.stringify(result, null, 2));
    return EXIT.ok;
  }
  out(`Last ${count(result.days, "day")}: ${count(result.uploads, "upload")}, ${size(result.bytes)}, ${count(result.shortLinkClicks, "short link click")}`);
  for (const destination of result.destinations) {
    out(`  ${plain(destination.name ?? destination.id)}: ${count(destination.uploads, "upload")}, ${size(destination.bytes)}`);
  }
  return EXIT.ok;
}

const LEVEL_LABELS: Record<string, string> = { ok: "OK", info: "Info", warning: "Warning", problem: "Problem", unknown: "Unknown" };

async function check(wanted: string | undefined, options: Options, io: IO, out: (t: string) => void) {
  const aktar = await client(options, io);
  const destination = wanted
    ? await findDestination(aktar, wanted)
    : await (async () => {
        const [{ defaultDestinationId }, all] = await Promise.all([aktar.status(), aktar.destinations()]);
        const selected = all.find((candidate) => candidate.id === defaultDestinationId);
        if (!selected) throw new UsageError("No destination is selected in Aktar; name one: aktar check <destination>.");
        return selected;
      })();
  if (destination.kind !== "s3") throw new AktarError("request-failed", NOT_S3_MESSAGE, 400);
  const result = await aktar.checkBucket(destination.id);
  // Problems make the exit code 1, for scripts.
  const code = result.results.some((item) => item.level === "problem") ? EXIT.failed : EXIT.ok;
  if (options.json) {
    out(JSON.stringify(result, null, 2));
    return code;
  }
  out(`${plain(result.destinationName)}: ${result.results.length} checks`);
  for (const item of result.results) {
    out(`  ${LEVEL_LABELS[item.level] ?? plain(item.level)}: ${plain(item.title)}`);
    if (item.detail) out(`    ${plain(item.detail)}`);
    if (item.fix) out(`    Fix: ${plain(item.fix)}`);
  }
  return code;
}

async function gif(args: string[], options: Options, io: IO, out: (t: string) => void, err: (t: string) => void) {
  if (args.length !== 1) throw new UsageError("aktar gif takes one video upload from history: its ID or link.");
  const aktar = await client(options, io);
  const found = await findUpload(aktar, args[0]);
  if (!found) throw new UsageError(`No upload in history matches ${args[0]}.`);
  if (!options.json && io.stderr.isTTY) err("aktar: making the GIF and uploading it...");
  const uploaded = await aktar.convertToGif(found.id);
  if (options.json) out(JSON.stringify(uploaded, null, 2));
  else show(uploaded, "GIF", "url", options, io, out, err);
  return EXIT.ok;
}

/** "1 upload", "2 uploads". */
function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}
