import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat, type FileHandle } from "node:fs/promises";
import http from "node:http";
import path from "node:path";

// The Aktar app's local API (Settings > Integrations). Aktar keeps the
// storage keys; this client only sends files to it on 127.0.0.1.

export const DEFAULT_PORT = 47913;
const REQUEST_TIMEOUT_MS = 30_000;
/** Bigger replies than any route sends; past this, something else is answering. */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
const HELLO_PREFIX = "aktar-hello-v1:";

/** The app proves it has the token before the client sends it (Aktar for Mac 0.18.0 / Windows 0.11.0). */
export const OUTDATED_APP_MESSAGE =
  "This version of Aktar can't prove it's Aktar before the token is sent, so the token wasn't sent. Update to Aktar for Mac 0.18.0 or Aktar for Windows 0.11.0 or later.";

export function unverifiedMessage(port: number) {
  return `The app on port ${port} couldn't prove it's Aktar, so the token wasn't sent. If Aktar is running, its token may have changed: run aktar login again.`;
}

export type Connection = { port: number; token: string };

/**
 * The id Aktar knows a token by: the first 16 lowercase hex characters of
 * SHA-256 over the token's UTF-8 bytes. Sent as `client=` in /v1/hello so an
 * app with several tokens proves itself with this one; older apps ignore it.
 */
export function tokenId(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex").slice(0, 16);
}

export type OutputFormat = "url" | "markdown" | "html" | "custom";

export type Status = {
  app: string;
  version: string;
  build: string;
  apiVersion: number;
  defaultDestinationId: string | null;
  outputFormat: OutputFormat;
};

/**
 * What kind of storage a destination is (Aktar for Mac 0.23.0 / desktop
 * 0.17.0 and later; older apps only had S3, so the client fills in "s3").
 * "http" is a custom uploader (ShareX-style): its server names each file
 * and answers with the link. Mac 0.28.0 / desktop 0.22.0 add "ftp" (FTP
 * and FTPS), "scp", "github", "immich", "pcloud" and "local" (a folder on
 * that computer); Nextcloud is "webdav" and Imgur "http". Kept open, so a
 * kind a newer app adds passes through as it is.
 */
export type DestinationKind = "s3" | "webdav" | "sftp" | "http" | "ftp" | "scp" | "github" | "immich" | "pcloud" | "local" | (string & {});

/**
 * What a destination can do (Mac 0.28.0 / desktop 0.22.0 send it; older
 * apps don't, see `capabilitiesOf`). The app answers 409 when one is
 * missing.
 */
export type Capabilities = {
  /** Aktar names the file and can address it by its key: folders, Replace File, keys in the bucket. */
  keys: boolean;
  /** Listing a folder: browsing the bucket. */
  list: boolean;
  /** Copying on the server (and so moving). */
  copy: boolean;
  /** Renaming on the server (moving without a copy). */
  rename: boolean;
  /** Presigned links that stop working. */
  temporaryLinks: boolean;
  /** Delete after (bucket lifecycle rules). */
  expiryRules: boolean;
  fileRequests: boolean;
  sharePages: boolean;
  /** A file's link is the public base URL + its key. Without it, use the upload's `url`, never build one. */
  keyLinks: boolean;
  /** Aktar can tell whether a key is taken. */
  exists: boolean;
  /** Aktar can delete files there (an upload's own `deletable` says for each). */
  delete: boolean;
};

export type Destination = {
  id: string;
  name: string;
  kind: DestinationKind;
  /** The preset ("cloudflareR2", "webdav", "nextcloud", "ftps", "customHTTP"...); `kind` says what storage it is. */
  provider: string;
  providerName: string;
  /** Empty for WebDAV and custom uploaders; SFTP keeps its base folder here. */
  bucket: string;
  publicBaseURL: string;
  isDefault: boolean;
  /** The file types and extensions an upload without a destination goes here for (Mac 0.14.0 / Windows 0.7.0). */
  useFor?: { kinds: string[]; extensions: string[] } | null;
  /** A custom uploader set up from the app's provider list ("imgur"); null otherwise. */
  uploadProvider?: string | null;
  /** What it can do; older apps leave it out. Use `capabilitiesOf`. */
  capabilities?: Partial<Capabilities> | null;
  /** Aktar Edge in front of this destination (docs/aktar-edge.md); null or left out without it. */
  edge?: EdgeInfo | null;
};

/** The Aktar Edge Worker a destination has: where Edge links point, how it's reached, its version. */
export type EdgeInfo = { url: string; mode: "route" | "workersDev" | (string & {}); version: string };

/** An upload's counts from Aktar Edge (E1). firstViewedAt is ISO 8601 or null. */
export type Views = { views: number; downloads: number; firstViewedAt: string | null };

/** A comment on a share page (E4): the name is empty when the visitor left it out; at is ISO 8601. */
export type Comment = { id: number | string; name: string; body: string; at: string };

/**
 * An upload's share page comments from Aktar Edge (E4): whether comments and
 * reactions are on, whether Turnstile checks them (else only rate limits),
 * reaction counts in the widget's order and the comments, newest last.
 */
export type Comments = { enabled: boolean; turnstile: boolean; reactions: Record<string, number>; comments: Comment[] };


const ALL: Capabilities = {
  keys: true,
  list: true,
  copy: true,
  rename: true,
  temporaryLinks: true,
  expiryRules: true,
  fileRequests: true,
  sharePages: true,
  keyLinks: true,
  exists: true,
  delete: true,
};
const NONE: Capabilities = {
  keys: false,
  list: false,
  copy: false,
  rename: false,
  temporaryLinks: false,
  expiryRules: false,
  fileRequests: false,
  sharePages: false,
  keyLinks: false,
  exists: false,
  // Each upload's `deletable` says; the app refuses the rest.
  delete: true,
};
const SERVER = { ...ALL, temporaryLinks: false, expiryRules: false, fileRequests: false };

/**
 * What each kind can do when the app doesn't say (apps before Mac 0.28.0 /
 * desktop 0.22.0, which only have s3, webdav, sftp and http). A kind this
 * client doesn't know gets nothing it could get wrong: no keys, browsing,
 * temporary links or Delete after.
 */
const KIND_CAPABILITIES: Record<string, Capabilities> = {
  s3: ALL,
  webdav: SERVER,
  sftp: SERVER,
  ftp: SERVER,
  github: SERVER,
  local: { ...SERVER, keyLinks: false, sharePages: false },
  pcloud: { ...SERVER, keyLinks: false, sharePages: false },
  scp: { ...SERVER, list: false, copy: false, rename: false },
  http: NONE,
  immich: NONE,
};

/** What a destination can do: what the app says, else what its kind can. */
export function capabilitiesOf(destination: Pick<Destination, "kind"> & { capabilities?: Partial<Capabilities> | null }): Capabilities {
  const fallback = KIND_CAPABILITIES[destination.kind] ?? NONE;
  const given = destination.capabilities;
  if (!given || typeof given !== "object") return fallback;
  const result = { ...fallback };
  for (const key of Object.keys(result) as (keyof Capabilities)[]) {
    if (typeof given[key] === "boolean") result[key] = given[key];
  }
  return result;
}

/**
 * What the commands and tools check before asking the app: a capability,
 * or "listing" (browsing), "folders" and "replace" (need keys), "move"
 * (copy or rename on the server).
 */
export type Capability = keyof Capabilities | "listing" | "folders" | "replace" | "move";

/** Whether a destination can do `capability`. */
export function supports(destination: Pick<Destination, "kind"> & { capabilities?: Partial<Capabilities> | null }, capability: Capability): boolean {
  const can = capabilitiesOf(destination);
  switch (capability) {
    case "listing":
      return can.keys && can.list;
    case "folders":
    case "replace":
      return can.keys;
    case "move":
      return can.keys && (can.copy || can.rename);
    default:
      return can[capability];
  }
}

/** The kind's name by itself, for messages. */
const KIND_NAMES: Record<string, string> = {
  s3: "S3",
  webdav: "WebDAV",
  sftp: "SFTP",
  http: "custom uploader",
  ftp: "FTP",
  scp: "SCP",
  github: "GitHub",
  immich: "Immich",
  pcloud: "pCloud",
  local: "folder",
};

/** Presets that name their storage better than their kind does. */
const PROVIDER_NAMES: Record<string, string> = { ftps: "FTPS", nextcloud: "Nextcloud" };
const UPLOAD_PROVIDER_NAMES: Record<string, string> = { imgur: "Imgur" };

type KindInfo = DestinationKind | { kind: DestinationKind; provider?: string; uploadProvider?: string | null };

/**
 * "S3", "WebDAV", "Nextcloud", "FTPS", "Imgur", "custom uploader",
 * "folder"... or the kind itself for one this client doesn't know, for
 * messages. Takes the kind, or a destination for its preset's name.
 */
export function kindName(of: KindInfo): string {
  if (typeof of !== "string") {
    const byUploader = of.uploadProvider ? UPLOAD_PROVIDER_NAMES[of.uploadProvider] : undefined;
    const byProvider = of.provider ? PROVIDER_NAMES[of.provider] : undefined;
    return byUploader ?? byProvider ?? kindName(of.kind);
  }
  return KIND_NAMES[of] ?? of;
}

/** "an S3", "an FTP", "a WebDAV", "a custom uploader": the kind's name with its article, for messages. */
export function aKindName(of: KindInfo): string {
  const name = kindName(of);
  // Acronyms read letter by letter: "an SFTP", "an FTP", but "a GitHub".
  const acronym = /^[A-Z][A-Z0-9]/.test(name);
  const vowelSound = acronym ? "AEFHILMNORSX".includes(name[0]) : /^[aeio]/i.test(name) || /^u(?!s|ni)/i.test(name);
  return `${vowelSound ? "an" : "a"} ${name}`;
}

/** "a WebDAV destination", "an SFTP destination", "a custom uploader", "an Imgur uploader": what a destination is, for messages. */
export function aDestinationKind(of: KindInfo): string {
  const kind = typeof of === "string" ? of : of.kind;
  if (kind === "http") {
    const uploader = typeof of === "string" || !of.uploadProvider ? undefined : UPLOAD_PROVIDER_NAMES[of.uploadProvider];
    return uploader ? `${aKindName(of)} uploader` : aKindName(of);
  }
  return `${aKindName(of)} destination`;
}

/** Every destination has `kind`: older apps leave it out, and they only had S3. */
function withKind(destination: Omit<Destination, "kind"> & { kind?: string | null }): Destination {
  return { ...destination, kind: typeof destination.kind === "string" && destination.kind ? destination.kind : "s3" };
}

export type Upload = {
  id: string;
  filename: string;
  /** For a custom uploader, just the link's path: always use `url` for the link. */
  objectKey: string;
  url: string;
  destinationId: string;
  destinationName: string;
  mimeType: string;
  size: number;
  createdAt: string;
  expiresAt?: string | null;
  formats: Record<OutputFormat, string>;
  /** Nothing was uploaded: the same file was already there, so Aktar reused its link. */
  reused?: boolean;
  /** The upload's active short link. `formats` already use it. Older apps and Windows leave it out; the client makes that null. */
  shortUrl?: string | null;
  /** Only right after an upload: Aktar tried to make a short link and couldn't, so the links are the original ones. */
  shortLinkError?: string;
  /**
   * Whether Aktar can delete the upload's file: false for a custom
   * uploader's upload without a deletion link. Older apps leave it out,
   * which means true (see `isDeletable`).
   */
  deletable?: boolean;
  /** When a new file was last written over it (Replace File). */
  replacedAt?: string | null;
  /** The Library (Mac 0.28.0 / desktop 0.22.0): older apps leave these out. */
  starred?: boolean;
  note?: string | null;
  /** Tag names. */
  tags?: string[];
  collections?: { id: string; name: string }[];
  /** The search matched it only through the text in the image (never sent). */
  textMatch?: boolean;
  /** History sync: the device that made it, absent for this computer's own. */
  origin?: string | null;
  /**
   * False when its destination isn't on this computer (an upload synced
   * from another device): Aktar can't delete or replace it here, and
   * answers 409 if asked.
   */
  destinationAvailable?: boolean;
  /** The service's ids for the upload (a custom uploader's deletion link...), when there are any. */
  remote?: Record<string, unknown> | null;
};

/** Whether an upload's destination is on this computer; older apps don't sync history, so every one is. */
export function isOnThisDevice(upload: Pick<Upload, "destinationAvailable">): boolean {
  return upload.destinationAvailable !== false;
}

/** The app's message for an upload synced from a device whose destination isn't here. */
export const NOT_ON_THIS_DEVICE_MESSAGE = "This upload's destination isn't on this device.";

/**
 * Whether Aktar can delete an upload's file here; older apps don't say,
 * and could delete every one. Never one whose destination isn't on this
 * computer.
 */
export function isDeletable(upload: Pick<Upload, "deletable" | "destinationAvailable">): boolean {
  return upload.deletable !== false && isOnThisDevice(upload);
}

/** What `PATCH /v1/uploads/{id}` changes; anything left out stays. */
export type UploadChanges = {
  starred?: boolean;
  /** Empty clears it. */
  note?: string;
  /** Tag names; an unknown one is created. */
  addTags?: string[];
  removeTags?: string[];
  /** Collection IDs. */
  addCollections?: string[];
  removeCollections?: string[];
};

export type Tag = { id: string; name: string; color?: string | null; count: number };
export type Collection = { id: string; name: string; count: number };

/** Apps before the Library (Mac 0.28.0 / desktop 0.22.0) don't know the route. */
export const NO_LIBRARY_MESSAGE =
  "This Aktar version has no tags or stars yet. Update to Aktar for Mac 0.28.0 or Aktar for Windows and Linux 0.22.0 or later.";

export type ShortLink = {
  id: string;
  shortUrl: string;
  targetUrl: string;
  provider: string;
  providerName: string;
  status: "active" | "expired" | "deleted" | "orphaned" | "unknown";
  createdAt: string;
  expiresAt: string | null;
  /** Null when the provider has no stats. */
  clicks: number | null;
  lastClickAt: string | null;
};

/** What happened to an object's short link when it was moved. */
export type ShortLinkStatus = "none" | "updated" | "orphaned" | "notUpdated";

/** Mac puts `reused` in the upload, Windows next to it. `shortLinkError` may come either way too. */
type UploadReply = { upload: Upload; reused?: boolean; shortLinkError?: string };

function withReused({ upload, reused, shortLinkError }: UploadReply): Upload {
  const value = upload.reused ?? reused;
  const error = upload.shortLinkError ?? shortLinkError;
  return withShortUrl({
    ...upload,
    ...(value === undefined ? {} : { reused: value }),
    ...(error === undefined ? {} : { shortLinkError: error }),
  });
}

/** A token of the app's local API, as `GET /v1/tokens` lists it (never with its secret). */
export type ApiToken = {
  id: string;
  name: string;
  access: "full" | "read" | (string & {});
  createdAt: string | null;
  lastUsedAt: string | null;
  isDefault: boolean;
};

export const NO_TOKENS_MESSAGE =
  "This version of Aktar has one token only and can't list tokens. Update Aktar to give each client a token of its own.";

/** An old app's "Not found" for a Library route, as a message that says what to do. */
function libraryError(error: unknown) {
  if (error instanceof AktarError && error.status === 404 && /^Not found/i.test(error.message)) {
    return new AktarError("request-failed", NO_LIBRARY_MESSAGE, 404);
  }
  return error;
}

/** Every upload has `shortUrl`, null when there's no short link (or the app doesn't know them). */
function withShortUrl(upload: Upload): Upload {
  return { ...upload, shortUrl: upload.shortUrl ?? null };
}

export type BucketListing = {
  prefix: string;
  folders: { prefix: string; name: string }[];
  objects: { key: string; name: string; size: number; lastModified?: string | null; url?: string | null }[];
  nextContinuationToken?: string | null;
};

export type TemporaryLink = { url: string; expiresAt: string };

export type WatchedFolders = {
  paused: boolean;
  pausedUntil?: string | null;
  folders: {
    id: string;
    name: string;
    path: string;
    enabled: boolean;
    status: string;
    destinationID?: string | null;
    waiting: number;
    uploading: number;
    failed: number;
    awaitingConfirmation: number;
  }[];
};

export type ErrorKind =
  /** Nothing is listening: Aktar isn't running, or its local API is off. */
  | "not-running"
  /** Aktar rejected the token. */
  | "unauthorized"
  /** Whatever answers on the port couldn't prove it's Aktar (or has another token), so the token wasn't sent. */
  | "unverified"
  /**
   * HTTP 409: the destination can't do what was asked (its kind has no
   * temporary links or Delete after, no link shortener is set up...), or the
   * upload was cancelled in Aktar. The message says which, in one line.
   */
  | "conflict"
  /** Aktar answered with an error of its own (storage, validation...). */
  | "request-failed";

export class AktarError extends Error {
  constructor(
    readonly kind: ErrorKind,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "AktarError";
  }
}

/**
 * A file to send: its path, or a file the caller already opened and
 * checked, whose bytes are then read from that descriptor (never reopened
 * by name). The caller closes the handle.
 */
export type FileSource = string | { path: string; handle: FileHandle };

const sourcePath = (source: FileSource) => (typeof source === "string" ? source : source.path);

type RequestOptions = {
  /** An array repeats the parameter. */
  query?: Record<string, string | number | string[] | undefined>;
  file?: { source: FileSource; onProgress?: (fraction: number) => void };
  json?: unknown;
  /** Sends no token: for /v1/hello. */
  anonymous?: boolean;
  /** 0 waits as long as it takes (a recording's upload). */
  timeoutMs?: number;
};

export type CaptureTarget = { display?: number; windowTitle?: string };

export type Recording = { state: "starting" | "recording" | "paused" | "stopping" | "failed"; elapsedSeconds: number; maxSeconds: number | null; requestedBy: string | null };

/** `box`: x, y, width, height as fractions of the image, from its top left corner. */
export type RecognizedText = { text: string; lines: { text: string; box: [number, number, number, number] }[] };

export type Gallery = { id: string; url: string; title: string; count: number };

export type FileRequest = { id: string; url: string; expiresAt: string; maxFiles: number };

export type Stats = {
  days: number;
  uploads: number;
  bytes: number;
  destinations: { id: string; name: string | null; uploads: number; bytes: number }[];
  shortLinkClicks: number;
};

/** Check Bucket (docs/checks-and-extras.md, part 3): one result per check, in the app's order. */
export type BucketCheckLevel = "ok" | "info" | "warning" | "problem" | "unknown";

export type BucketCheck = {
  destinationId: string;
  destinationName: string;
  checkedAt: string;
  results: { id: string; level: BucketCheckLevel; title: string; detail: string | null; fix: string | null; action: string | null }[];
};

export const NOT_S3_MESSAGE = "Check Bucket is for S3-compatible destinations; this one has no bucket to check.";

export const NEWER_APP_MESSAGE =
  "This needs a newer Aktar (Mac 0.30.0 or desktop 0.24.0 or later). Update Aktar, then try again.";

/** A 404 "Not found." from an app without the endpoint becomes NEWER_APP_MESSAGE. */
async function newerApp<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AktarError && error.status === 404 && /^Not found\.?$/i.test(error.message)) {
      throw new AktarError("request-failed", NEWER_APP_MESSAGE, 404);
    }
    throw error;
  }
}

/** `short=1` forces a short link, `short=0` skips it, nothing lets the destination decide. */
function shortQuery(short: boolean | undefined) {
  return short === undefined ? undefined : short ? 1 : 0;
}

export class Client {
  constructor(readonly connection: Connection) {}

  /** Settled once the app on the port proved it has the token; every request waits for it. */
  private verified?: Promise<void>;

  /**
   * Asks the app to prove it has the token (an HMAC of a random nonce)
   * before the token is sent, so another program squatting the port while
   * Aktar isn't running never gets the token or any file.
   */
  verify(): Promise<void> {
    if (!this.verified) {
      const check = this.hello();
      this.verified = check;
      // A failed check is tried again next time (Aktar may have started meanwhile).
      check.catch(() => {
        if (this.verified === check) this.verified = undefined;
      });
    }
    return this.verified;
  }

  private async hello() {
    const nonce = randomBytes(32).toString("base64url");
    let reply: { app?: unknown; proof?: unknown };
    try {
      reply = await this.request("GET", "hello", { query: { nonce, client: tokenId(this.connection.token) }, anonymous: true });
    } catch (error) {
      if (error instanceof AktarError && error.kind !== "not-running" && error.status !== undefined) {
        throw new AktarError("unverified", OUTDATED_APP_MESSAGE, error.status);
      }
      throw error;
    }
    const expected = createHmac("sha256", this.connection.token).update(`${HELLO_PREFIX}${nonce}`, "utf8").digest();
    const proof = typeof reply.proof === "string" && /^[0-9a-f]{64}$/.test(reply.proof) ? Buffer.from(reply.proof, "hex") : undefined;
    if (reply.app !== "Aktar" || !proof || !timingSafeEqual(proof, expected)) {
      throw new AktarError("unverified", unverifiedMessage(this.connection.port));
    }
  }

  status() {
    return this.request<Status>("GET", "status");
  }

  async destinations() {
    return (await this.request<{ destinations: Destination[] }>("GET", "destinations")).destinations.map(withKind);
  }

  /**
   * `query` takes the app's search syntax (tag:bug, in:design, is:starred,
   * has:note, type:image, dest:r2, after:2026-11-01...; older apps match
   * plain text only). `tag` (all of them), `collectionId` and `starred`
   * narrow it further, on apps with the Library.
   */
  async uploads(
    query: { query?: string; destinationId?: string; limit?: number; tag?: string[]; collectionId?: string; starred?: boolean } = {},
  ) {
    const { starred, ...rest } = query;
    return (
      await this.request<{ uploads: Upload[] }>("GET", "uploads", { query: { ...rest, starred: starred ? 1 : undefined } })
    ).uploads.map(withShortUrl);
  }

  /** Stars, notes and tags an upload (Mac 0.28.0 / desktop 0.22.0); returns it. */
  async updateUpload(id: string, changes: UploadChanges) {
    try {
      return withShortUrl(await this.request<Upload>("PATCH", `uploads/${encodeURIComponent(id)}`, { json: changes }));
    } catch (error) {
      throw libraryError(error);
    }
  }

  /** Every tag, with how many uploads have it. */
  async tags() {
    try {
      const reply = await this.request<Tag[] | { tags: Tag[] }>("GET", "tags");
      return Array.isArray(reply) ? reply : (reply.tags ?? []);
    } catch (error) {
      throw libraryError(error);
    }
  }

  async collections() {
    try {
      const reply = await this.request<Collection[] | { collections: Collection[] }>("GET", "collections");
      return Array.isArray(reply) ? reply : (reply.collections ?? []);
    } catch (error) {
      throw libraryError(error);
    }
  }

  /**
   * Without a `prefix`, Aktar names the file with the destination's path
   * template, like a drop on the menu bar. With one, the file keeps its
   * name inside that folder. `filename` (the file's own by default) is the
   * name Aktar goes by: {filename} and {ext} in the template, and history.
   * `expires` is in days; leaving it out keeps the file, whatever Aktar's
   * menu bar is set to. `short` makes a short link (true) or doesn't
   * (false); left out, the destination's setting decides. `downloads`
   * (1 to 100, Aktar Edge) makes the link stop after that many downloads and
   * the file deleted with the last one; the answer's `url` is that link.
   */
  async uploadFile(
    file: FileSource,
    options: {
      filename?: string;
      destinationId?: string;
      prefix?: string;
      expires?: number;
      short?: boolean;
      downloads?: number;
      onProgress?: (fraction: number) => void;
    } = {},
  ) {
    const { onProgress, filename, short, ...query } = options;
    const response = await this.request<UploadReply>("POST", "uploads", {
      query: { filename: filename ?? path.basename(sourcePath(file)), ...query, short: shortQuery(short) },
      file: { source: file, onProgress },
    });
    return withReused(response);
  }

  /**
   * Writes `filePath` over an upload in history, keeping its key and link
   * (Aktar for Mac 0.14.0 / Windows 0.7.0 or later).
   */
  async replaceUpload(id: string, file: FileSource, onProgress?: (fraction: number) => void) {
    const response = await this.request<UploadReply>("POST", `uploads/${encodeURIComponent(id)}/replace`, {
      file: { source: file, onProgress },
    });
    return withReused(response);
  }

  /** Writes `file` over the object at `key`, which keeps its link. Not for custom uploaders, which have no keys. */
  async replaceObject(destinationId: string, key: string, file: FileSource, onProgress?: (fraction: number) => void) {
    const response = await this.request<UploadReply>("PUT", `destinations/${encodeURIComponent(destinationId)}/objects`, {
      query: { key },
      file: { source: file, onProgress },
    });
    return withReused(response);
  }

  /**
   * Deletes an upload's file from its storage (a custom uploader's through
   * its deletion link) and the entry from history.
   */
  deleteUpload(id: string) {
    return this.request<{ deleted: string }>("DELETE", `uploads/${encodeURIComponent(id)}`);
  }

  /** An upload's thumbnail as PNG, or null when there's none (thumbnails off, or not a kind that has one). */
  async uploadThumbnail(id: string, px = 512) {
    const { body } = await this.send("GET", `uploads/${encodeURIComponent(id)}/thumbnail`, { query: { px } });
    return body.length > 0 ? body : null;
  }

  /** One page of a bucket: the folders and files right under `prefix`. */
  listObjects(destinationId: string, options: { prefix?: string; continuationToken?: string } = {}) {
    return this.request<BucketListing>("GET", `destinations/${encodeURIComponent(destinationId)}/objects`, { query: options });
  }

  /** A presigned link to `key`, valid for `expiresIn` seconds (one minute to seven days). */
  temporaryLink(destinationId: string, key: string, expiresIn: number) {
    return this.request<TemporaryLink>("POST", `destinations/${encodeURIComponent(destinationId)}/links`, {
      json: { key, expiresIn },
    });
  }

  watchedFolders() {
    return this.request<WatchedFolders>("GET", "watched-folders");
  }

  /** Pauses watching for `minutes`, or until resumed when it's left out. */
  pauseWatching(minutes?: number) {
    return this.request<WatchedFolders>("POST", "watched-folders/pause", minutes === undefined ? {} : { json: { minutes } });
  }

  resumeWatching() {
    return this.request<WatchedFolders>("POST", "watched-folders/resume");
  }

  async uploadClipboard(options: { destinationId?: string; expires?: number; short?: boolean } = {}) {
    const { short, ...query } = options;
    return withReused(await this.request<UploadReply>("POST", "uploads/clipboard", { query: { ...query, short: shortQuery(short) } }));
  }

  /**
   * Makes a short link for an upload with its destination's link
   * shortener, or returns the one it already has.
   */
  async createShortLink(id: string) {
    const response = await this.request<{ shortLink: ShortLink; upload: Upload }>("POST", `uploads/${encodeURIComponent(id)}/short-link`);
    return { shortLink: response.shortLink, upload: withShortUrl(response.upload) };
  }

  /**
   * Views and downloads Aktar Edge counted for an upload (Mac and desktop
   * apps with Edge). 404 from an app without the endpoint means update
   * Aktar; 404 with a message means the destination has no Edge.
   */
  async views(id: string) {
    return newerApp(() => this.request<Views>("GET", `uploads/${encodeURIComponent(id)}/views`));
  }

  /**
   * A link to an upload that stops after `downloads` downloads (1 to 100),
   * through Aktar Edge. The file is copied under a new key and deleted with
   * the last download; the upload itself stays.
   */
  async limitedLink(id: string, downloads: number) {
    return newerApp(() => this.request<{ url: string }>("POST", `uploads/${encodeURIComponent(id)}/limited-link`, { json: { downloads } }));
  }

  /**
   * Comments and reactions on an upload's share page (the gallery page for a
   * gallery), from Aktar Edge. 404 with a message means no Edge, 400 means
   * no share page.
   */
  async comments(id: string) {
    return newerApp(() => this.request<Comments>("GET", `uploads/${encodeURIComponent(id)}/comments`));
  }

  /** Turns comments and reactions on or off for an upload's share page; answers like comments(). */
  async setComments(id: string, enabled: boolean) {
    return newerApp(() => this.request<Comments>("PUT", `uploads/${encodeURIComponent(id)}/comments`, { json: { enabled } }));
  }

  /** Deletes one comment from an upload's share page. */
  async deleteComment(id: string, commentId: string) {
    return newerApp(() =>
      this.request<{ ok: boolean }>("DELETE", `uploads/${encodeURIComponent(id)}/comments/${encodeURIComponent(commentId)}`),
    );
  }

  /** An upload's short link, with clicks when the provider counts them, or null when it has none. */
  async shortLink(id: string) {
    return (await this.request<{ shortLink: ShortLink | null }>("GET", `uploads/${encodeURIComponent(id)}/short-link`)).shortLink ?? null;
  }

  /**
   * The app's tokens (Mac and desktop apps with named tokens; full-access
   * tokens only). Older apps answer 404, which becomes NO_TOKENS_MESSAGE.
   */
  async tokens() {
    try {
      const reply = await this.request<ApiToken[] | { tokens: ApiToken[] }>("GET", "tokens");
      return Array.isArray(reply) ? reply : (reply.tokens ?? []);
    } catch (error) {
      if (error instanceof AktarError && error.status === 404 && /^Not found/i.test(error.message)) {
        throw new AktarError("request-failed", NO_TOKENS_MESSAGE, 404);
      }
      throw error;
    }
  }

  // Screen capture, recording, text recognition, pages, file requests and
  // stats (Mac 0.30.0 / desktop 0.24.0, docs/screen-recording.md part 4).
  // Older apps answer 404, which becomes a message to update Aktar.

  /** A screenshot of a display (1 = the main one) or a window whose title contains `windowTitle`: the PNG, or with `upload` the upload. */
  async capture(target: CaptureTarget & { upload: true }): Promise<Upload>;
  async capture(target?: CaptureTarget & { upload?: false }): Promise<Buffer>;
  async capture(target: CaptureTarget & { upload?: boolean } = {}): Promise<Upload | Buffer> {
    return newerApp(async () => {
      if (target.upload) return withShortUrl((await this.request<UploadReply>("POST", "captures", { json: target })).upload);
      return (await this.send("POST", "captures", { json: target })).body;
    });
  }

  /** Starts recording the screen; it ends by itself after `maxSeconds` (default 60, at most 600). */
  startRecording(options: CaptureTarget & { audio?: boolean; maxSeconds?: number } = {}) {
    return newerApp(async () => (await this.request<{ recording: Recording }>("POST", "recordings", { json: options })).recording);
  }

  /** Stops the recording and returns its upload once it's done. */
  stopRecording() {
    return newerApp(async () => withShortUrl((await this.request<UploadReply>("POST", "recordings/current/stop", { timeoutMs: 0 })).upload));
  }

  /** The running recording, or null. */
  recording() {
    return newerApp(async () => (await this.request<{ recording: Recording | null }>("GET", "recordings/current")).recording ?? null);
  }

  /** The text in an image, recognized on this computer. */
  recognizeText(file: FileSource) {
    return newerApp(() => this.request<RecognizedText>("POST", "text-recognition", { file: { source: file } }));
  }

  /** One gallery page of uploads already made. */
  createGallery(uploadIds: string[], title?: string) {
    return newerApp(async () => (await this.request<{ gallery: Gallery }>("POST", "galleries", { json: { uploadIds, title } })).gallery);
  }

  /** The upload's share page link, made when it has none and its destination allows pages. */
  createSharePage(id: string) {
    return newerApp(async () => (await this.request<{ sharePage: { url: string } }>("POST", `uploads/${encodeURIComponent(id)}/share-page`)).sharePage);
  }

  /** A link others upload files to (expiresIn in seconds). */
  createFileRequest(options: { destinationId?: string; title?: string; note?: string; expiresIn?: number; maxFiles?: number; maxBytes?: number } = {}) {
    return newerApp(async () => (await this.request<{ fileRequest: FileRequest }>("POST", "file-requests", { json: options })).fileRequest);
  }

  /** Reads the bucket's settings (public access, CORS, lifecycle rules, versioning...) without changing anything. */
  checkBucket(destinationId: string) {
    return newerApp(async () => {
      try {
        return await this.request<BucketCheck>("GET", `destinations/${encodeURIComponent(destinationId)}/check`, { timeoutMs: 60_000 });
      } catch (error) {
        // The desktop app answers "not-s3"; the Mac app a sentence with code "not-s3".
        if (error instanceof AktarError && error.status === 400 && /not-s3|isn.t S3-compatible/i.test(error.message)) {
          throw new AktarError("request-failed", NOT_S3_MESSAGE, 400);
        }
        throw error;
      }
    });
  }

  /** A video upload made into a GIF, uploaded as a new file (it can take a while). */
  convertToGif(id: string) {
    return newerApp(async () => withShortUrl((await this.request<UploadReply>("POST", `uploads/${encodeURIComponent(id)}/gif`, { timeoutMs: 0 })).upload));
  }

  /** Uploads and bytes in the last `days` days, per destination. */
  stats(days = 30) {
    return newerApp(() => this.request<Stats>("GET", "stats", { query: { days } }));
  }

  private async request<T>(method: string, route: string, options: RequestOptions = {}): Promise<T> {
    const { body } = await this.send(method, route, options);
    try {
      const text = body.toString("utf8");
      return (text ? JSON.parse(text) : {}) as T;
    } catch {
      return {} as T;
    }
  }

  /** The raw reply of a successful request; anything else becomes an AktarError. */
  private async send(method: string, route: string, options: RequestOptions = {}): Promise<{ body: Buffer }> {
    if (!options.anonymous) await this.verify();
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (Array.isArray(value)) for (const item of value) search.append(key, item);
      else if (value !== undefined) search.set(key, String(value));
    }
    const query = search.toString();

    const headers: Record<string, string | number> = { Accept: "application/json" };
    if (!options.anonymous) headers.Authorization = `Bearer ${this.connection.token}`;
    let fileSize = 0;
    const jsonBody = options.json === undefined ? undefined : Buffer.from(JSON.stringify(options.json), "utf8");
    if (jsonBody) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = jsonBody.length;
    } else if (options.file) {
      const { source } = options.file;
      fileSize = (typeof source === "string" ? await stat(source) : await source.handle.stat()).size;
      headers["Content-Type"] = "application/octet-stream";
      headers["Content-Length"] = fileSize;
    } else if (method !== "GET") {
      headers["Content-Length"] = 0;
    }

    return new Promise<{ body: Buffer }>((resolve, reject) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: this.connection.port,
          method,
          path: `/v1/${route}${query ? `?${query}` : ""}`,
          headers,
          // An upload takes as long as the storage provider needs. The file
          // is streamed, never read into memory, whatever its size.
          timeout: options.timeoutMs ?? (options.file ? 0 : REQUEST_TIMEOUT_MS),
        },
        (res) => {
          const chunks: Buffer[] = [];
          let received = 0;
          res.on("data", (chunk: Buffer) => {
            received += chunk.length;
            if (received > MAX_RESPONSE_BYTES) {
              res.destroy();
              reject(new AktarError("request-failed", "Aktar's reply was too big."));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            const body = Buffer.concat(chunks);
            const status = res.statusCode ?? 0;
            if (status >= 200 && status < 300) {
              resolve({ body });
              return;
            }
            let payload: unknown = {};
            try {
              payload = JSON.parse(body.toString("utf8"));
            } catch {
              // Not JSON; fall back to the status code below.
            }
            const message = (payload as { error?: string }).error ?? `Aktar responded with HTTP ${status}.`;
            const kind = status === 401 ? "unauthorized" : status === 409 ? "conflict" : "request-failed";
            reject(new AktarError(kind, message, status));
          });
        },
      );

      req.on("timeout", () => req.destroy(new Error("Aktar took too long to respond.")));
      req.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code === "ECONNREFUSED") {
          reject(new AktarError("not-running", "Aktar isn't running, or its local API is turned off (Settings > Integrations)."));
        } else if (error.code === "EPIPE" || error.code === "ECONNRESET") {
          // Aktar closes the connection early when it rejects a request, or quits mid-upload.
          reject(new AktarError("request-failed", "Aktar closed the connection before the request finished."));
        } else {
          reject(new AktarError("request-failed", error.message));
        }
      });

      if (jsonBody) {
        req.end(jsonBody);
      } else if (options.file) {
        const { onProgress } = options.file;
        const { source } = options.file;
        // A checked file is read from the descriptor that was checked, from its start.
        const stream =
          typeof source === "string" ? createReadStream(source) : source.handle.createReadStream({ start: 0, autoClose: false });
        let sent = 0;
        stream.on("data", (chunk) => {
          sent += chunk.length;
          onProgress?.(fileSize > 0 ? sent / fileSize : 1);
        });
        stream.on("error", (error) => req.destroy(error));
        stream.pipe(req);
      } else {
        req.end();
      }
    });
  }
}
