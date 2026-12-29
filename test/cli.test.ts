import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { after, before, describe, test } from "node:test";
import { aDestinationKind, aKindName, capabilitiesOf, isDeletable, supports, tokenId } from "../src/api.js";
import { nameGroup } from "../src/batch.js";
import { linkSeconds, painter, progressBar, run, screenshotName, VERSION, type IO } from "../src/run.js";

// A stand-in for Aktar's local API: the same routes, auth and error shapes.
const TOKEN = "test-token";
const destinations = [
  { id: "D1", name: "Screenshots", kind: "s3", provider: "cloudflareR2", providerName: "Cloudflare R2", bucket: "shots", publicBaseURL: "https://shots.example.com", isDefault: true },
  // Without kind, as apps before Mac 0.23.0 / desktop 0.17.0 send it.
  { id: "D2", name: "Builds", provider: "amazonS3", providerName: "Amazon S3", bucket: "builds", publicBaseURL: "https://builds.example.com", isDefault: false },
  { id: "D3", name: "Cloud", kind: "webdav", provider: "webdav", providerName: "WebDAV", bucket: "", publicBaseURL: "https://cloud.example.com/files", isDefault: false },
  // A custom uploader: its server names the files and returns the links.
  { id: "D4", name: "Paste", kind: "http", provider: "customHTTP", providerName: "Custom Uploader", bucket: "", publicBaseURL: "", isDefault: false },
];
const received: { url: string; bytes: number }[] = [];
const OLD_ID = "0B6C2F8E-3D1A-4C55-9E2B-7A41D0C3E9F1";
const SHORT_ID = "6F1E0D2C-8B7A-4E3D-9C1B-0A2F4E6D8C1A";
const BUILD_ID = "9A8B7C6D-5E4F-4A3B-8C2D-1E0F9A8B7C6D";
const SHORT_URL = "https://s.example.com/x7Kp2";
const PASTE_ID = "3C2B1A09-8F7E-4D6C-9B5A-4E3D2C1B0A99";
const AWAY_ID = "7D6C5B4A-3E2F-4A1B-9C8D-7E6F5A4B3C2D";
/** The bodies of PATCH /v1/uploads/{id}. */
const patches: unknown[] = [];

/** An upload whose short link `formats` already use, as the app sends it. */
function shortened(upload: ReturnType<typeof uploadFor>) {
  return {
    ...upload,
    shortUrl: SHORT_URL,
    formats: { url: SHORT_URL, markdown: `![${upload.filename}](${SHORT_URL})`, html: `<img src="${SHORT_URL}" alt="">`, custom: `[${upload.filename}](${SHORT_URL})` },
  };
}

function shortLinkFor(target: string) {
  return {
    id: "L1",
    shortUrl: SHORT_URL,
    targetUrl: target,
    provider: "shlink",
    providerName: "Shlink",
    status: "active",
    createdAt: "2026-10-06T12:00:00Z",
    expiresAt: null,
    clicks: 3,
    lastClickAt: null,
  };
}

function uploadFor(filename: string, destinationId = "D1") {
  const url = `https://shots.example.com/2026/09/${filename}`;
  return {
    id: `U-${filename}`,
    filename,
    objectKey: `2026/09/${filename}`,
    url,
    destinationId,
    destinationName: destinationId === "D1" ? "Screenshots" : "Builds",
    mimeType: "image/png",
    size: 3,
    createdAt: "2026-09-30T12:00:00Z",
    expiresAt: null,
    formats: { url, markdown: `![${filename}](${url})`, html: `<img src="${url}" alt="">`, custom: `[${filename}](${url})` },
  };
}

/** What Aktar answers on /v1/hello: proof that it has the token. */
function hello(nonce: string | null, token = TOKEN) {
  return { app: "Aktar", proof: createHmac("sha256", token).update(`aktar-hello-v1:${nonce}`).digest("hex") };
}

/** Uploads of slow-*.png the stand-in has at the moment, and the most it had. */
const atOnce = { now: [] as string[], most: 0, sameName: false };

const server = http.createServer((req, res) => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const chunks: Buffer[] = [];
  req.on("data", (chunk: Buffer) => chunks.push(chunk));
  req.on("end", () => {
    if (req.method === "GET" && req.url?.startsWith("/v1/hello?")) return send(200, hello(new URL(req.url, "http://localhost").searchParams.get("nonce")));
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { error: "Missing or invalid API token." });
    const url = new URL(req.url ?? "/", "http://localhost");
    received.push({ url: req.url ?? "", bytes: Buffer.concat(chunks).length });
    if (req.method === "GET" && url.pathname === "/v1/status") {
      return send(200, { app: "Aktar", version: "0.7.0", build: "10", apiVersion: 1, defaultDestinationId: "D1", outputFormat: "url" });
    }
    if (req.method === "GET" && url.pathname === "/v1/destinations") return send(200, { destinations });
    // Aktar Edge counts (docs/aktar-edge.md E1): OLD_ID's destination has Edge, BUILD_ID's doesn't.
    if (req.method === "GET" && url.pathname === `/v1/uploads/${OLD_ID}/views`) return send(200, { views: 12, downloads: 1, firstViewedAt: "2026-12-10T08:30:00Z" });
    if (req.method === "GET" && url.pathname === `/v1/uploads/${BUILD_ID}/views`) return send(404, { error: "This upload's destination has no Aktar Edge." });
    // Share page comments (E4): OLD_ID has a page on an Edge destination, BUILD_ID's destination has no Edge.
    if (url.pathname === `/v1/uploads/${OLD_ID}/comments` && (req.method === "GET" || req.method === "PUT")) {
      const enabled = req.method === "PUT" ? Boolean(JSON.parse(Buffer.concat(chunks).toString("utf8")).enabled) : true;
      return send(200, {
        enabled,
        turnstile: false,
        reactions: { "👍": 3, "❤️": 0, "🎉": 1 },
        comments: [
          { id: 7, name: "Ayşe", body: "Nice shot\nThanks", at: "2026-12-12T09:15:00Z" },
          { id: 9, name: "", body: "Where is this?", at: "2026-12-13T18:02:30.500Z" },
        ],
      });
    }
    if (req.method === "DELETE" && url.pathname === `/v1/uploads/${OLD_ID}/comments/7`) return send(200, { ok: true });
    if (req.method === "GET" && url.pathname === `/v1/uploads/${BUILD_ID}/comments`) return send(404, { error: "This upload's destination has no Aktar Edge." });
    // E2 limited links: the same split.
    if (req.method === "POST" && url.pathname === `/v1/uploads/${OLD_ID}/limited-link`) {
      const { downloads } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      return send(201, { url: `https://shots.example.com/aktar-limited/abcdefghijklmnopqrstuv/old.png#${downloads}` });
    }
    if (req.method === "POST" && url.pathname === "/v1/uploads/U-a.png/share-page") return send(201, { sharePage: { url: "https://shots.example.com/2026/09/a.png.html" } });
    if (req.method === "POST" && url.pathname === "/v1/uploads/U-b.png/share-page") return send(400, { error: "This destination can't hold pages." });
    if (req.method === "POST" && url.pathname === `/v1/uploads/${BUILD_ID}/limited-link`) return send(400, { error: "This destination has no Aktar Edge." });
    // E3: the app answers a long link through Edge, the same shape as a presigned one.
    if (req.method === "POST" && /^\/v1\/destinations\/D[12]\/links$/.test(url.pathname)) {
      const { key, expiresIn } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      return send(200, { url: `https://shots.example.com/_aktar/s/token/${key}?in=${expiresIn}`, expiresAt: "2027-01-12T12:00:00Z" });
    }
    if (req.method === "GET" && url.pathname === "/v1/tokens") {
      return send(200, [
        { id: tokenId(TOKEN), name: "Default", access: "full", createdAt: null, lastUsedAt: "2026-12-08T09:00:00Z", isDefault: true },
        { id: "0123456789abcdef", name: "Raycast", access: "read", createdAt: "2026-12-08T10:00:00Z", lastUsedAt: null, isDefault: false },
      ]);
    }
    if (req.method === "GET" && url.pathname === "/v1/uploads") {
      return send(200, {
        uploads: [
          { ...uploadFor("old.png"), id: OLD_ID },
          { ...shortened(uploadFor("linked.png")), id: SHORT_ID, starred: true, tags: ["bug", "q4 launch"] },
          { ...uploadFor("build.zip", "D2"), id: BUILD_ID },
          { ...uploadFor("\u001b]52;c;cm0gLXJm\u0007x.png"), id: "U-escape" },
          { ...uploadFor("paste.png", "D4"), id: PASTE_ID, destinationName: "Paste", objectKey: "f/x1y2.png", url: "https://i.example.net/f/x1y2.png", deletable: false },
          // Synced from another Mac whose destination isn't on this one.
          { ...uploadFor("away.png"), id: AWAY_ID, origin: "Studio Mac", destinationAvailable: false },
        ],
      });
    }
    if (req.method === "POST" && url.pathname === `/v1/uploads/${OLD_ID}/short-link`) {
      const upload = { ...shortened(uploadFor("old.png")), id: OLD_ID };
      return send(201, { shortLink: shortLinkFor(upload.url), upload });
    }
    if (req.method === "POST" && url.pathname === `/v1/uploads/${SHORT_ID}/short-link`) {
      const upload = { ...shortened(uploadFor("linked.png")), id: SHORT_ID };
      return send(200, { shortLink: shortLinkFor(upload.url), upload });
    }
    if (req.method === "POST" && url.pathname === `/v1/uploads/${BUILD_ID}/short-link`) {
      return send(409, { error: "Builds has no link shortener set up." });
    }
    // The app's answer when the destination it picks has no Delete after.
    if (req.method === "POST" && url.pathname.startsWith("/v1/uploads") && url.searchParams.get("expires") === "7" && !url.searchParams.get("destinationId")) {
      return send(409, { error: "Auto-delete isn't set up for this destination." });
    }
    if (req.method === "POST" && url.pathname === "/v1/uploads") {
      const filename = url.searchParams.get("filename") ?? "";
      if (filename.startsWith("slow")) {
        // slow-<ms>.png answers after that long.
        const started = Number(/\d+/.exec(filename)?.[0]);
        atOnce.now.push(filename);
        atOnce.most = Math.max(atOnce.most, atOnce.now.length);
        if (atOnce.now.filter((name) => name === filename).length > 1) atOnce.sameName = true;
        setTimeout(() => {
          atOnce.now.splice(atOnce.now.indexOf(filename), 1);
          send(201, { upload: { ...uploadFor(filename, "D1"), reused: false } });
        }, started);
        return;
      }
      if (filename === "locked.png") return send(401, { error: "Missing or invalid API token." });
      if (filename === "broken.png") return send(502, { error: "The bucket said no." });

      const upload = uploadFor(filename, url.searchParams.get("destinationId") ?? "D1");
      // The Mac says `reused` in the upload, Windows next to it.
      if (filename === "same.png") return send(201, { upload: { ...upload, reused: true } });
      if (filename === "again.png") return send(201, { upload, reused: true });
      if (url.searchParams.get("short") === "1") {
        if (filename === "failed.png") return send(201, { upload: { ...upload, shortUrl: null }, shortLinkError: "Shlink said 503." });
        return send(201, { upload: shortened(upload) });
      }
      return send(201, { upload: { ...upload, reused: false } });
    }
    if (req.method === "POST" && url.pathname === "/v1/uploads/clipboard") {
      const upload = uploadFor("clipboard.png");
      return send(201, { upload: url.searchParams.get("short") === "1" ? shortened(upload) : upload });
    }
    if (req.method === "PATCH" && url.pathname === `/v1/uploads/${OLD_ID}`) {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      patches.push(body);
      return send(200, { ...uploadFor("old.png"), id: OLD_ID, starred: body.starred ?? false, note: null, tags: body.addTags ?? [], collections: [] });
    }
    // Check Bucket and GIFs (docs/checks-and-extras.md part 3, docs/recording-tools.md part 1).
    if (req.method === "GET" && url.pathname === "/v1/destinations/D1/check") {
      return send(200, {
        destinationId: "D1",
        destinationName: "Screenshots",
        checkedAt: "2026-12-10T12:00:00Z",
        results: [
          { id: "public-listing", level: "ok", title: "Public listing", detail: "Anonymous listing is refused.", fix: null, action: null },
          { id: "lifecycle-multipart", level: "warning", title: "Unfinished uploads", detail: "No rule removes them.", fix: "Add a rule.", action: "add-abort-rule" },
        ],
      });
    }
    if (req.method === "GET" && url.pathname === "/v1/destinations/D2/check") {
      return send(200, {
        destinationId: "D2",
        destinationName: "Builds",
        checkedAt: "2026-12-10T12:00:00Z",
        results: [{ id: "public-write", level: "problem", title: "Public write", detail: "Anyone can upload.", fix: "Remove the statement.", action: null }],
      });
    }
    if (req.method === "POST" && url.pathname === `/v1/uploads/${OLD_ID}/gif`) {
      return send(201, { upload: { ...uploadFor("old.gif"), mimeType: "image/gif" } });
    }
    if (req.method === "POST" && url.pathname === `/v1/uploads/${OLD_ID}/replace`) return send(200, { upload: { ...uploadFor("old.png"), id: OLD_ID } });
    if (req.method === "PUT" && url.pathname === "/v1/destinations/D2/objects") {
      return send(200, { upload: uploadFor(url.searchParams.get("key") ?? "", "D2") });
    }
    send(404, { error: "Not found." });
  });
});

let port = 0;
let dir = "";

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
  dir = await mkdtemp(path.join(os.tmpdir(), "aktar-cli-"));
  await writeFile(path.join(dir, "a.png"), "abc");
  await writeFile(path.join(dir, "b.png"), "abc");
  await writeFile(path.join(dir, "broken.png"), "abc");
  await writeFile(path.join(dir, "same.png"), "abc");
  await writeFile(path.join(dir, "again.png"), "abc");
  await writeFile(path.join(dir, "failed.png"), "abc");
});

after(() => server.close());

/** Runs the CLI with its own config folder and captures what it prints. */
async function cli(args: string[], env: NodeJS.ProcessEnv = {}, stdinText?: string, tty = false, errTTY = false) {
  const stdout = Object.assign(new PassThrough(), { isTTY: tty });
  const stderr = Object.assign(new PassThrough(), { isTTY: errTTY });
  const stdin = new PassThrough();
  let outText = "";
  let errText = "";
  stdout.on("data", (chunk) => (outText += chunk));
  stderr.on("data", (chunk) => (errText += chunk));
  if (stdinText !== undefined) stdin.end(stdinText);
  const io: IO = { stdout, stderr, stdin, env: { XDG_CONFIG_HOME: path.join(dir, "config"), APPDATA: path.join(dir, "config"), ...env } };
  const code = await run(args, io);
  return { code, out: outText, err: errText };
}

const loggedIn = () => ({ AKTAR_TOKEN: TOKEN, AKTAR_PORT: String(port) });

describe("upload", () => {
  test("prints one link per file", async () => {
    const result = await cli(["upload", path.join(dir, "a.png"), path.join(dir, "b.png")], loggedIn());
    assert.equal(result.code, 0);
    assert.equal(result.out, "https://shots.example.com/2026/09/a.png\nhttps://shots.example.com/2026/09/b.png\n");
  });

  test("sends the file bytes and options", async () => {
    received.length = 0;
    await cli(["upload", path.join(dir, "a.png"), "-d", "builds", "--expires", "7"], loggedIn());
    const upload = received.find((request) => request.url.startsWith("/v1/uploads?"));
    assert.ok(upload);
    assert.equal(upload.bytes, 3);
    const query = new URL(upload.url, "http://x").searchParams;
    assert.equal(query.get("filename"), "a.png");
    assert.equal(query.get("destinationId"), "D2");
    assert.equal(query.get("expires"), "7");
  });

  test("--json prints the uploads", async () => {
    const result = await cli(["upload", path.join(dir, "a.png"), "--json"], loggedIn());
    assert.equal(result.code, 0);
    const uploads = JSON.parse(result.out);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].url, "https://shots.example.com/2026/09/a.png");
    assert.equal(uploads[0].formats.markdown, "![a.png](https://shots.example.com/2026/09/a.png)");
  });

  test("--format picks a copy format", async () => {
    const result = await cli(["upload", path.join(dir, "a.png"), "-f", "markdown"], loggedIn());
    assert.equal(result.out, "![a.png](https://shots.example.com/2026/09/a.png)\n");
  });

  test("keeps going after a failed file and exits 1", async () => {
    const result = await cli(["upload", path.join(dir, "broken.png"), path.join(dir, "a.png")], loggedIn());
    assert.equal(result.code, 1);
    assert.equal(result.out, "https://shots.example.com/2026/09/a.png\n");
    assert.match(result.err, /broken\.png: The bucket said no\./);
  });

  describe("several files", () => {
    const link = (name: string) => `https://shots.example.com/2026/09/${name}\n`;
    async function make(...names: string[]) {
      const files = names.map((name) => path.join(dir, name));
      for (const file of files) {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, "abc");
      }
      Object.assign(atOnce, { now: [], most: 0, sameName: false });
      received.length = 0;
      return files;
    }

    test("three at a time, links in the order given", async () => {
      const names = ["slow-200.png", "slow-20.png", "slow-120.png", "slow-10.png", "slow-60.png", "slow-5.png"];
      const files = await make(...names);
      const result = await cli(["upload", ...files], loggedIn());
      assert.equal(result.code, 0);
      assert.equal(result.out, names.map(link).join(""));
      assert.equal(atOnce.most, 3);
      const json = await cli(["upload", ...files, "--json"], loggedIn());
      assert.deepEqual(JSON.parse(json.out).map((upload: { filename: string }) => upload.filename), names);
    });

    test("a failed file is reported in its place", async () => {
      const [slow, quick] = await make("slow-80.png", "slow-10.png");
      const result = await cli(["upload", slow, path.join(dir, "broken.png"), quick], loggedIn());
      assert.equal(result.code, 1);
      assert.equal(result.out, link("slow-80.png") + link("slow-10.png"));
      assert.equal(result.err, `aktar: ${path.join(dir, "broken.png")}: The bucket said no.\n`);
    });

    test("files with the same name wait for each other", async () => {
      const files = await make("one/slow-40.png", "two/slow-40.png", "three/slow-40.png", "slow-30.png");
      const result = await cli(["upload", ...files, "--folder", "docs"], loggedIn());
      assert.equal(result.code, 0);
      assert.equal(result.out, link("slow-40.png").repeat(3) + link("slow-30.png"));
      assert.equal(atOnce.sameName, false);
      assert.equal(atOnce.most, 2);
    });

    test("stops when Aktar refuses the token, after printing what did go up", async () => {
      const files = await make("slow-30.png", "locked.png", "slow-60.png", "slow-1.png", "slow-2.png");
      const result = await cli(["upload", ...files], loggedIn());
      assert.notEqual(result.code, 0);
      assert.notEqual(result.code, 1);
      assert.equal(result.out, link("slow-30.png") + link("slow-60.png"));
      assert.equal(received.filter((request) => request.url.startsWith("/v1/uploads?")).length, 3);
    });

    test("one progress bar in a terminal: the first file's that isn't done", async () => {
      const files = await make("slow-90.png", "slow-10.png");
      const { err } = await cli(["upload", ...files], loggedIn(), undefined, false, true);
      const names = [...err.matchAll(/slow-\d+\.png/g)].map(([name]) => name);
      assert.ok(names.includes("slow-90.png"));
      assert.equal(names.lastIndexOf("slow-90.png") < names.indexOf("slow-10.png"), true);
      assert.ok(err.endsWith("\r\u001b[2K"));
    });

    test("names that may become the same", () => {
      assert.equal(nameGroup("/a/Shot 2.PNG"), nameGroup("/b/shot.jpg"));
      assert.equal(nameGroup("shot 2 3.png"), "shot");
      assert.notEqual(nameGroup("shot-2.png"), nameGroup("shot.png"));
    });
  });

  test("--expires is refused for a WebDAV destination before anything is sent", async () => {
    received.length = 0;
    for (const args of [["upload", path.join(dir, "a.png")], ["upload", "--clipboard"]]) {
      const result = await cli([...args, "-d", "Cloud", "--expires", "7"], loggedIn());
      assert.equal(result.code, 2);
      assert.match(result.err, /^aktar: "Cloud" is a WebDAV destination, which can't delete files after a while, so --expires doesn't work with it\.$/m);
    }
    assert.ok(!received.some((request) => request.url.startsWith("/v1/uploads")));
    // Keeping the file is fine anywhere.
    assert.equal((await cli(["upload", path.join(dir, "a.png"), "-d", "Cloud", "--expires", "0"], loggedIn())).code, 0);
  });

  test("--folder and --expires are refused for a custom uploader before anything is sent", async () => {
    received.length = 0;
    const folder = await cli(["upload", path.join(dir, "a.png"), "-d", "Paste", "--folder", "docs"], loggedIn());
    assert.equal(folder.code, 2);
    assert.match(folder.err, /^aktar: "Paste" is a custom uploader: its server names its files and has no keys or folders, so --folder doesn't work with it\.$/m);
    const expires = await cli(["upload", path.join(dir, "a.png"), "-d", "Paste", "--expires", "7"], loggedIn());
    assert.equal(expires.code, 2);
    assert.match(expires.err, /^aktar: "Paste" is a custom uploader, which can't delete files after a while, so --expires doesn't work with it\.$/m);
    assert.ok(!received.some((request) => request.url.startsWith("/v1/uploads")));
    assert.equal((await cli(["upload", path.join(dir, "a.png"), "-d", "Paste"], loggedIn())).code, 0);
  });

  test("a 409 from Aktar is one plain line and exit 1", async () => {
    const result = await cli(["upload", path.join(dir, "a.png"), "--expires", "7"], loggedIn());
    assert.equal(result.code, 1);
    assert.equal(result.err, `aktar: ${path.join(dir, "a.png")}: Auto-delete isn't set up for this destination.\n`);
    const clipboard = await cli(["upload", "--clipboard", "--expires", "7"], loggedIn());
    assert.equal(clipboard.code, 1);
    assert.equal(clipboard.err, "aktar: Auto-delete isn't set up for this destination.\n");
  });

  test("--clipboard uploads the clipboard", async () => {
    const result = await cli(["upload", "--clipboard"], loggedIn());
    assert.equal(result.out, "https://shots.example.com/2026/09/clipboard.png\n");
  });

  test("checks every file before uploading any", async () => {
    received.length = 0;
    const result = await cli(["upload", path.join(dir, "a.png"), path.join(dir, "missing.png")], loggedIn());
    assert.equal(result.code, 2);
    assert.match(result.err, /No such file/);
    assert.equal(received.length, 0);
  });

  test("rejects bad options", async () => {
    assert.equal((await cli(["upload", path.join(dir, "a.png"), "--expires", "2"], loggedIn())).code, 2);
    assert.equal((await cli(["upload", path.join(dir, "a.png"), "-f", "pdf"], loggedIn())).code, 2);
    assert.equal((await cli(["upload"], loggedIn())).code, 2);
    const unknown = await cli(["upload", path.join(dir, "a.png"), "-d", "nope"], loggedIn());
    assert.equal(unknown.code, 2);
    assert.match(unknown.err, /"Screenshots", "Builds"/);
  });
});

describe("--name", () => {
  const sentName = async (args: string[]) => {
    received.length = 0;
    const result = await cli(["upload", path.join(dir, "a.png"), ...args], loggedIn());
    assert.equal(result.code, 0, result.err);
    const upload = received.find((request) => request.url.startsWith("/v1/uploads?"));
    assert.ok(upload);
    return new URL(upload.url, "http://x").searchParams;
  };

  test("sends the new name, with the file's extension if it has none", async () => {
    assert.equal((await sentName(["--name", "diagram"])).get("filename"), "diagram.png");
    assert.equal((await sentName(["--name", "diagram.webp"])).get("filename"), "diagram.webp");
    assert.equal((await sentName(["--name", " my/team\\shot "])).get("filename"), "myteamshot.png");
  });

  test("works with --folder", async () => {
    const query = await sentName(["--name", "cover", "--folder", "docs/2026"]);
    assert.equal(query.get("filename"), "cover.png");
    assert.equal(query.get("prefix"), "docs/2026");
  });

  test("needs exactly one file and a name", async () => {
    received.length = 0;
    const two = await cli(["upload", path.join(dir, "a.png"), path.join(dir, "b.png"), "--name", "x"], loggedIn());
    assert.equal(two.code, 2);
    assert.match(two.err, /one file at a time/);
    assert.equal((await cli(["upload", "--clipboard", "--name", "x"], loggedIn())).code, 2);
    assert.equal((await cli(["upload", path.join(dir, "a.png"), "--name", " / "], loggedIn())).code, 2);
    assert.equal((await cli(["upload", path.join(dir, "a.png"), "--name", ""], loggedIn())).code, 2);
    assert.equal(received.length, 0);
  });
});

describe("reused uploads", () => {
  test("say so on stderr and keep stdout to the links", async () => {
    const result = await cli(["upload", path.join(dir, "same.png"), path.join(dir, "again.png"), path.join(dir, "a.png")], loggedIn());
    assert.equal(result.code, 0);
    assert.equal(
      result.out,
      "https://shots.example.com/2026/09/same.png\nhttps://shots.example.com/2026/09/again.png\nhttps://shots.example.com/2026/09/a.png\n",
    );
    const notes = result.err.trim().split("\n");
    assert.equal(notes.length, 2);
    assert.equal(notes[0], `aktar: ${path.join(dir, "same.png")}: already uploaded, reused the existing link`);
    assert.match(notes[1], /again\.png: already uploaded, reused the existing link$/);
  });

  test("--json has reused, from either place", async () => {
    const result = await cli(["upload", path.join(dir, "same.png"), path.join(dir, "again.png"), path.join(dir, "a.png"), "--json"], loggedIn());
    assert.equal(result.err, "");
    assert.deepEqual(
      JSON.parse(result.out).map((upload: { reused?: boolean }) => upload.reused),
      [true, true, false],
    );
  });
});

describe("QR codes", () => {
  const blocks = /[\u2580\u2584\u2588]{29}/;

  test("--qr prints a QR code of the link under each one", async () => {
    const result = await cli(["upload", path.join(dir, "a.png"), path.join(dir, "b.png"), "--qr", "-f", "markdown"], loggedIn());
    assert.equal(result.code, 0);
    const lines = result.out.trimEnd().split("\n");
    assert.equal(lines[0], "![a.png](https://shots.example.com/2026/09/a.png)");
    assert.match(lines[1], blocks);
    const second = lines.indexOf("![b.png](https://shots.example.com/2026/09/b.png)");
    assert.ok(second > 1);
    assert.match(lines[second + 1], blocks);
    // Piped: no color codes.
    assert.doesNotMatch(result.out, /\u001b/);
  });

  test("--qr draws with color on a terminal, unless NO_COLOR", async () => {
    const file = path.join(dir, "a.png");
    assert.match((await cli(["upload", file, "--qr"], loggedIn(), undefined, true)).out, /\u001b\[38;5;16;48;5;231m/);
    assert.doesNotMatch((await cli(["upload", file, "--qr"], { ...loggedIn(), NO_COLOR: "1" }, undefined, true)).out, /\u001b/);
    assert.doesNotMatch((await cli(["upload", file], loggedIn(), undefined, true)).out, blocks);
  });

  test("--qr doesn't go with --json", async () => {
    assert.equal((await cli(["upload", path.join(dir, "a.png"), "--qr", "--json"], loggedIn())).code, 2);
  });

  test("aktar qr prints a QR code of the text, without Aktar", async () => {
    const result = await cli(["qr", "https://getaktar.com"]);
    assert.equal(result.code, 0);
    const lines = result.out.trimEnd().split("\n");
    // Version 2: 25 modules plus 4 on each side, two per line.
    assert.equal(lines.length, 17);
    assert.ok(lines.every((line) => [...line].length === 33));
  });

  test("aktar qr with an upload ID shows that upload's link", async () => {
    const result = await cli(["qr", OLD_ID.toLowerCase()], loggedIn());
    assert.equal(result.code, 0);
    const [link, ...code] = result.out.trimEnd().split("\n");
    assert.equal(link, "https://shots.example.com/2026/09/old.png");
    assert.match(code[0], blocks);

    const missing = await cli(["qr", "11111111-2222-3333-4444-555555555555"], loggedIn());
    assert.equal(missing.code, 1);
    assert.match(missing.err, /No upload with ID/);
  });

  test("aktar qr --png saves a PNG", async () => {
    const file = path.join(dir, "link.png");
    const result = await cli(["qr", "https://getaktar.com", "--png", file]);
    assert.equal(result.code, 0);
    assert.equal(result.out, `Saved to ${file}\n`);
    const png = await readFile(file);
    assert.equal(png.subarray(1, 4).toString(), "PNG");
    assert.equal(png.readUInt32BE(16), 33 * 16);
  });

  test("aktar qr needs one argument", async () => {
    assert.equal((await cli(["qr"])).code, 2);
    assert.equal((await cli(["qr", "a", "b"])).code, 2);
    assert.equal((await cli(["upload", path.join(dir, "a.png"), "--png", "x.png"], loggedIn())).code, 2);
  });
});

describe("short links", () => {
  const sentShort = async (args: string[]) => {
    received.length = 0;
    const result = await cli(["upload", ...args], loggedIn());
    assert.equal(result.code, 0, result.err);
    const upload = received.find((request) => request.url.startsWith("/v1/uploads?") || request.url.startsWith("/v1/uploads/clipboard"));
    assert.ok(upload);
    return new URL(upload.url, "http://x").searchParams.get("short");
  };

  test("--short and --no-short ask for one or none, for files and the clipboard", async () => {
    assert.equal(await sentShort([path.join(dir, "a.png"), "--short"]), "1");
    assert.equal(await sentShort([path.join(dir, "a.png"), "--no-short"]), "0");
    assert.equal(await sentShort([path.join(dir, "a.png")]), null);
    assert.equal(await sentShort(["--clipboard", "--short"]), "1");
    assert.equal(await sentShort(["--clipboard", "--no-short"]), "0");
  });

  test("--short with --no-short is a usage error", async () => {
    received.length = 0;
    assert.equal((await cli(["upload", path.join(dir, "a.png"), "--short", "--no-short"], loggedIn())).code, 2);
    assert.equal((await cli(["replace", OLD_ID, path.join(dir, "a.png"), "--short"], loggedIn())).code, 2);
    assert.equal(received.length, 0);
  });

  test("prints the short link, in every format, and its QR code", async () => {
    const file = path.join(dir, "a.png");
    assert.equal((await cli(["upload", file, "--short"], loggedIn())).out, `${SHORT_URL}\n`);
    assert.equal((await cli(["upload", file, "--short", "-f", "markdown"], loggedIn())).out, `![a.png](${SHORT_URL})\n`);
    assert.equal((await cli(["upload", "--clipboard", "--short"], loggedIn())).out, `${SHORT_URL}\n`);
    const [, ...code] = (await cli(["upload", file, "--short", "--qr"], loggedIn())).out.split("\n");
    assert.equal(code.join("\n"), (await cli(["qr", SHORT_URL])).out);
  });

  test("--json always has shortUrl", async () => {
    const plain = JSON.parse((await cli(["upload", path.join(dir, "a.png"), "--json"], loggedIn())).out);
    assert.equal(plain[0].shortUrl, null);
    const short = JSON.parse((await cli(["upload", path.join(dir, "a.png"), "--short", "--json"], loggedIn())).out);
    assert.equal(short[0].shortUrl, SHORT_URL);
    assert.equal(short[0].formats.markdown, `![a.png](${SHORT_URL})`);
  });

  test("a failed short link is noted on stderr, with the original link on stdout", async () => {
    const result = await cli(["upload", path.join(dir, "failed.png"), "--short"], loggedIn());
    assert.equal(result.code, 0);
    assert.equal(result.out, "https://shots.example.com/2026/09/failed.png\n");
    assert.match(result.err, /failed\.png: couldn't make a short link, printed the original link: Shlink said 503\.\n$/);
  });

  test("history shows short links, and --json always has shortUrl", async () => {
    const text = await cli(["history"], loggedIn());
    assert.match(text.out, new RegExp(`linked\\.png {2}https://shots\\.example\\.com/2026/09/linked\\.png {2}${SHORT_URL}( {2}#.*)?$`, "m"));
    assert.match(text.out, /old\.png {2}https:\/\/shots\.example\.com\/2026\/09\/old\.png$/m);
    const json = JSON.parse((await cli(["history", "--json"], loggedIn())).out);
    assert.deepEqual(
      json.map((upload: { shortUrl: string | null }) => upload.shortUrl),
      [null, SHORT_URL, null, null, null, null],
    );
  });

  test("aktar short makes one, or shows the one there is", async () => {
    received.length = 0;
    const created = await cli(["short", OLD_ID], loggedIn());
    assert.equal(created.code, 0, created.err);
    assert.equal(created.out, `${SHORT_URL}\n`);
    assert.ok(received.some((request) => request.url === `/v1/uploads/${OLD_ID}/short-link`));

    const existing = await cli(["short", SHORT_URL, "--json"], loggedIn());
    assert.equal(existing.code, 0, existing.err);
    const shortLink = JSON.parse(existing.out);
    assert.equal(shortLink.shortUrl, SHORT_URL);
    assert.equal(shortLink.targetUrl, "https://shots.example.com/2026/09/linked.png");
    assert.equal(shortLink.clicks, 3);

    const byLink = await cli(["short", "https://shots.example.com/2026/09/old.png"], loggedIn());
    assert.equal(byLink.out, `${SHORT_URL}\n`);
  });

  test("aktar short fails without a shortener or an upload", async () => {
    const noShortener = await cli(["short", BUILD_ID], loggedIn());
    assert.equal(noShortener.code, 1);
    assert.match(noShortener.err, /no link shortener/);
    assert.equal((await cli(["short", "11111111-2222-3333-4444-555555555555"], loggedIn())).code, 2);
    assert.equal((await cli(["short", "notes.txt"], loggedIn())).code, 2);
    assert.equal((await cli(["short"], loggedIn())).code, 2);
  });

  test("aktar qr with an upload ID uses its short link", async () => {
    const [link] = (await cli(["qr", SHORT_ID], loggedIn())).out.split("\n");
    assert.equal(link, SHORT_URL);
  });
});

describe("connection", () => {
  test("says how to log in when there's no token", async () => {
    const result = await cli(["upload", path.join(dir, "a.png")]);
    assert.equal(result.code, 3);
    assert.match(result.err, /aktar login/);
  });

  test("a wrong token exits 3, and isn't sent", async () => {
    received.length = 0;
    const result = await cli(["status"], { AKTAR_TOKEN: "wrong", AKTAR_PORT: String(port) });
    assert.equal(result.code, 3);
    assert.match(result.err, /couldn't prove it's Aktar, so the token wasn't sent/);
    assert.match(result.err, /run aktar login again/i);
    assert.equal(received.length, 0);
  });

  /** Runs `status` against a server that answers /v1/hello with `reply`, and returns what it got. */
  async function againstImpostor(reply: (nonce: string | null) => { status: number; body: unknown }) {
    const seen: { url: string; authorization?: string }[] = [];
    const impostor = http.createServer((req, res) => {
      seen.push({ url: req.url ?? "", authorization: req.headers.authorization });
      const { status, body } = req.url?.startsWith("/v1/hello?")
        ? reply(new URL(req.url, "http://localhost").searchParams.get("nonce"))
        : { status: 200, body: { app: "Aktar", version: "9", build: "1", apiVersion: 1, defaultDestinationId: null, outputFormat: "url" } };
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => impostor.listen(0, "127.0.0.1", resolve));
    try {
      const result = await cli(["upload", path.join(dir, "a.png")], { AKTAR_TOKEN: TOKEN, AKTAR_PORT: String((impostor.address() as AddressInfo).port) });
      return { result, seen };
    } finally {
      impostor.close();
    }
  }

  test("never sends the token or a file to something that can't prove it's Aktar", async () => {
    const wrongProof = await againstImpostor(() => ({ status: 200, body: { app: "Aktar", proof: "0".repeat(64) } }));
    assert.equal(wrongProof.result.code, 3);
    assert.match(wrongProof.result.err, /couldn't prove it's Aktar/);
    assert.deepEqual(wrongProof.seen.map((request) => request.url.split("?")[0]), ["/v1/hello"]);
    assert.equal(wrongProof.seen[0].authorization, undefined);
    const nonce = new URL(wrongProof.seen[0].url, "http://x").searchParams.get("nonce") ?? "";
    assert.match(nonce, /^[A-Za-z0-9_-]{43}$/);
    // The token's id, so an app with several tokens proves itself with this one.
    assert.equal(new URL(wrongProof.seen[0].url, "http://x").searchParams.get("client"), tokenId(TOKEN));

    // Another token's proof isn't enough either.
    const otherToken = await againstImpostor((nonce) => ({ status: 200, body: hello(nonce, "other-token") }));
    assert.equal(otherToken.result.code, 3);
    assert.equal(otherToken.seen.length, 1);
  });

  test("an Aktar without /v1/hello gets no token and a hint to update", async () => {
    for (const status of [404, 401]) {
      const old = await againstImpostor(() => ({ status, body: { error: "Not found." } }));
      assert.equal(old.result.code, 3);
      assert.match(old.result.err, /Update to Aktar for Mac 0\.18\.0 or Aktar for Windows 0\.11\.0/);
      assert.equal(old.seen.length, 1);
      assert.equal(old.seen[0].authorization, undefined);
    }
  });

  test("proves Aktar once per process, before the first request", async () => {
    received.length = 0;
    const result = await cli(["status"], loggedIn());
    assert.equal(result.code, 0);
    // received only logs authenticated requests: status and destinations, after one hello.
    assert.equal(received.length, 2);
  });

  test("Aktar not running exits 3", async () => {
    const result = await cli(["status"], { AKTAR_TOKEN: TOKEN, AKTAR_PORT: "1" });
    assert.equal(result.code, 3);
    assert.match(result.err, /isn't running/);
  });

  test("login checks the token and saves it for later", async () => {
    const env = { XDG_CONFIG_HOME: path.join(dir, "login"), APPDATA: path.join(dir, "login") };
    const bad = await cli(["login", "--port", String(port)], env, "wrong\n");
    assert.equal(bad.code, 3);

    const good = await cli(["login", "--port", String(port)], env, `${TOKEN}\n`);
    assert.equal(good.code, 0);
    assert.equal(good.err, "");
    const flag = await cli(["login", "--port", String(port), "--token", TOKEN], env);
    assert.equal(flag.code, 0);
    assert.match(flag.err, /warning: a token on the command line can be seen by other programs/);
    assert.match(good.out, /Connected to Aktar 0\.7\.0/);
    const file = process.platform === "win32" ? path.join(dir, "login", "aktar", "cli.json") : path.join(dir, "login", "aktar", "cli.json");
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { token: TOKEN, port });
    if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);

    const status = await cli(["status"], env);
    assert.equal(status.code, 0);
    assert.match(status.out, /Destination: Screenshots \(Cloudflare R2, shots\)/);

    assert.equal((await cli(["logout"], env)).code, 0);
    assert.equal((await cli(["status"], env)).code, 3);
  });
});

describe("listing", () => {
  test("destinations marks the selected one", async () => {
    const result = await cli(["destinations"], loggedIn());
    assert.match(result.out, /^\* Screenshots/m);
    assert.match(result.out, /^ {2}Builds/m);
  });

  test("destinations show their kind, s3 when the app doesn't say", async () => {
    const result = await cli(["destinations"], loggedIn());
    assert.match(result.out, /^\* Screenshots {2}s3 {2}Cloudflare R2 {2}shots {2}D1$/m);
    assert.match(result.out, /^ {2}Builds {2}s3 {2}Amazon S3 {2}builds {2}D2$/m);
    assert.match(result.out, /^ {2}Cloud {2}webdav {2}WebDAV {2}- {2}D3$/m);
    assert.match(result.out, /^ {2}Paste {2}http {2}Custom Uploader {2}- {2}D4$/m);
    const json = JSON.parse((await cli(["destinations", "--json"], loggedIn())).out);
    assert.deepEqual(
      json.map((destination: { kind: string }) => destination.kind),
      ["s3", "s3", "webdav", "http"],
    );
  });

  test("text output drops control characters from what the app sends", async () => {
    const result = await cli(["history"], loggedIn());
    assert.doesNotMatch(result.out, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/);
    assert.match(result.out, /\?\]52;c;cm0gLXJm\?x\.png/);
  });

  test("history lists uploads", async () => {
    const result = await cli(["history", "old"], loggedIn());
    assert.match(result.out, /2026-09-30 {2}old\.png {2}https:\/\/shots\.example\.com\/2026\/09\/old\.png/);
  });

  test("history shows stars, tags and uploads from other devices", async () => {
    const result = await cli(["history"], loggedIn());
    assert.match(result.out, /^2026-09-30 {2}\* linked\.png {2}\S+ {2}https:\/\/s\.example\.com\/x7Kp2 {2}#bug #q4-launch$/m);
    assert.match(result.out, /^2026-09-30 {2}away\.png {2}\S+ {2}\(from Studio Mac, not on this device\)$/m);
  });

  test("history --tag and --starred filter in the app", async () => {
    received.length = 0;
    await cli(["history", "invoice", "--tag", "bug", "--tag", "q4 launch", "--starred"], loggedIn());
    const sent = new URL(received.find((request) => request.url.startsWith("/v1/uploads"))?.url ?? "", "http://localhost");
    assert.deepEqual(sent.searchParams.getAll("tag"), ["bug", "q4 launch"]);
    assert.equal(sent.searchParams.get("starred"), "1");
    assert.equal(sent.searchParams.get("query"), 'invoice tag:bug tag:"q4 launch" is:starred');
    assert.equal((await cli(["history", "--tag", " "], loggedIn())).code, 2);
  });

  test("tag, untag, star and unstar change an upload", async () => {
    patches.length = 0;
    const tagged = await cli(["tag", OLD_ID, "bug", "ui"], loggedIn());
    assert.equal(tagged.code, 0);
    assert.equal(tagged.out, "old.png: #bug #ui\n");
    await cli(["untag", uploadFor("old.png").url, "bug"], loggedIn());
    const starred = await cli(["star", OLD_ID], loggedIn());
    assert.equal(starred.out, "old.png: starred\n");
    await cli(["unstar", OLD_ID, "--json"], loggedIn());
    assert.deepEqual(patches, [{ addTags: ["bug", "ui"] }, { removeTags: ["bug"] }, { starred: true }, { starred: false }]);
    assert.equal((await cli(["tag", OLD_ID], loggedIn())).code, 2);
    assert.equal((await cli(["star", "nope"], loggedIn())).code, 2);
    // An app from before the Library doesn't know the route.
    const old = await cli(["star", BUILD_ID], loggedIn());
    assert.equal(old.code, 1);
    assert.match(old.err, /Update to Aktar for Mac 0\.28\.0/);
  });

  test("history --json passes deletable on as Aktar sends it", async () => {
    const uploads = JSON.parse((await cli(["history", "--json"], loggedIn())).out);
    assert.equal(uploads.find((upload: { id: string }) => upload.id === PASTE_ID).deletable, false);
    assert.equal(uploads.find((upload: { id: string }) => upload.id === OLD_ID).deletable, undefined);
  });

  test("--help and --version", async () => {
    assert.match((await cli(["--help"])).out, /aktar upload <file>/);
    assert.equal((await cli(["--version"])).out, `${VERSION}\n`);
    assert.equal((await cli([])).code, 2);
  });
});

describe("replace", () => {
  test("replaces an upload from history by ID or link", async () => {
    received.length = 0;
    const byId = await cli(["replace", OLD_ID, path.join(dir, "a.png")], loggedIn());
    assert.equal(byId.code, 0);
    assert.match(byId.out, /old\.png/);
    const call = received.find((request) => request.url === `/v1/uploads/${OLD_ID}/replace`);
    assert.equal(call?.bytes, 3);
    const byLink = await cli(["replace", uploadFor("old.png").url, path.join(dir, "a.png")], loggedIn());
    assert.equal(byLink.code, 0);
  });

  test("replaces a key in a destination's bucket", async () => {
    received.length = 0;
    const result = await cli(["replace", "/docs/a.png", path.join(dir, "a.png"), "-d", "D2", "--json"], loggedIn());
    assert.equal(result.code, 0);
    assert.ok(received.some((request) => request.url === "/v1/destinations/D2/objects?key=docs%2Fa.png"));
    assert.equal(JSON.parse(result.out).id, uploadFor("docs/a.png", "D2").id);
  });

  test("refuses a custom uploader's uploads and keys before sending anything", async () => {
    received.length = 0;
    for (const args of [[PASTE_ID], ["https://i.example.net/f/x1y2.png"], ["f/x1y2.png", "-d", "Paste"]]) {
      const [target, ...rest] = args;
      const result = await cli(["replace", target, path.join(dir, "a.png"), ...rest], loggedIn());
      assert.equal(result.code, 2, target);
      assert.match(result.err, /^aktar: "Paste" is a custom uploader: its server names its files and has no keys or folders, so its files can't be replaced\. Upload the new file instead; it gets a new link\.$/m);
    }
    assert.ok(!received.some((request) => request.url.includes("/replace") || request.url.includes("/objects")));
  });

  test("refuses an upload whose destination isn't on this device", async () => {
    received.length = 0;
    const result = await cli(["replace", AWAY_ID, path.join(dir, "a.png")], loggedIn());
    assert.equal(result.code, 2);
    assert.match(result.err, /^aktar: This upload's destination isn't on this device\.$/m);
    assert.ok(!received.some((request) => request.url.includes("/replace")));
  });

  test("rejects bad usage", async () => {
    assert.equal((await cli(["replace", OLD_ID], loggedIn())).code, 2);
    assert.equal((await cli(["replace", OLD_ID, path.join(dir, "missing.png")], loggedIn())).code, 2);
    assert.equal((await cli(["replace", OLD_ID, path.join(dir, "a.png"), "--expires", "7"], loggedIn())).code, 2);
    assert.equal((await cli(["replace", "https://cdn.example.com/nope.png", path.join(dir, "a.png")], loggedIn())).code, 2);
  });
});

describe("destination kinds", () => {
  test("human names, from the preset and the custom uploader too", () => {
    assert.equal(aDestinationKind({ kind: "ftp", provider: "ftps" }), "an FTPS destination");
    assert.equal(aDestinationKind({ kind: "ftp", provider: "ftp" }), "an FTP destination");
    assert.equal(aDestinationKind({ kind: "webdav", provider: "nextcloud" }), "a Nextcloud destination");
    assert.equal(aDestinationKind({ kind: "http", provider: "customHTTP", uploadProvider: "imgur" }), "an Imgur uploader");
    assert.equal(aDestinationKind("http"), "a custom uploader");
    assert.deepEqual(
      ["scp", "github", "immich", "pcloud", "local", "s3", "sftp"].map((kind) => aKindName(kind)),
      ["an SCP", "a GitHub", "an Immich", "a pCloud", "a folder", "an S3", "an SFTP"],
    );
  });

  test("capabilities from the app win; without them, the kind's", () => {
    assert.equal(capabilitiesOf({ kind: "s3" }).temporaryLinks, true);
    assert.equal(capabilitiesOf({ kind: "webdav" }).expiryRules, false);
    assert.equal(capabilitiesOf({ kind: "webdav" }).keys, true);
    assert.equal(capabilitiesOf({ kind: "http" }).keyLinks, false);
    assert.equal(capabilitiesOf({ kind: "s3", capabilities: { temporaryLinks: false } }).temporaryLinks, false);
    // A kind this client doesn't know gets nothing it could get wrong.
    const unknown = capabilitiesOf({ kind: "teleport" });
    assert.deepEqual([unknown.keys, unknown.list, unknown.temporaryLinks, unknown.expiryRules], [false, false, false, false]);
    assert.equal(supports({ kind: "scp" }, "listing"), false);
    assert.equal(supports({ kind: "scp" }, "replace"), true);
    assert.equal(supports({ kind: "pcloud" }, "keyLinks"), false);
  });

  test("an upload not on this device can't be deleted here", () => {
    assert.equal(isDeletable({ deletable: true, destinationAvailable: false }), false);
    assert.equal(isDeletable({}), true);
  });
});

describe("tokens", () => {
  test("a token's id is the first 16 hex characters of its SHA-256", () => {
    assert.equal(tokenId(TOKEN), createHash("sha256").update(TOKEN, "utf8").digest("hex").slice(0, 16));
    assert.match(tokenId("akt_x"), /^[0-9a-f]{16}$/);
  });

  test("lists the app's tokens and marks the one in use", async () => {
    const result = await cli(["tokens"], loggedIn());
    assert.equal(result.code, 0);
    const lines = result.out.trim().split("\n");
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^\* Default \(default\)  full access  last used 2026-12-08  [0-9a-f]{8}$/);
    assert.match(lines[1], /^  Raycast  read only  never used  01234567$/);

    const json = await cli(["tokens", "--json"], loggedIn());
    const listed = JSON.parse(json.out) as { name: string; current: boolean }[];
    assert.deepEqual(listed.map((token) => [token.name, token.current]), [["Default", true], ["Raycast", false]]);
  });

  test("an app without tokens says it's too old", async () => {
    const old = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const [status, body] = url.pathname === "/v1/hello" ? [200, hello(url.searchParams.get("nonce"))] : [404, { error: "Not found." }];
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => old.listen(0, "127.0.0.1", resolve));
    try {
      const result = await cli(["tokens"], { AKTAR_TOKEN: TOKEN, AKTAR_PORT: String((old.address() as AddressInfo).port) });
      assert.equal(result.code, 1);
      assert.match(result.err, /can't list tokens\. Update Aktar/);
    } finally {
      old.close();
    }
  });
});

describe("capture, record, ocr and the rest (docs/screen-recording.md part 4)", () => {
  test("a screenshot is named like the app's", () => {
    assert.equal(screenshotName(new Date(2026, 11, 9, 14, 5, 3)), "Screenshot 2026-12-09 at 14.05.03.png");
  });

  test("bad flags are usage errors", async () => {
    assert.equal((await cli(["capture", "--display", "1", "--window", "x"], loggedIn())).code, 2);
    assert.equal((await cli(["capture", "--upload", "--output", "a.png"], loggedIn())).code, 2);
    assert.equal((await cli(["record"], loggedIn())).code, 2);
    assert.equal((await cli(["record", "start", "--max-seconds", "601"], loggedIn())).code, 2);
    assert.equal((await cli(["record", "start", "--audio", "--no-audio"], loggedIn())).code, 2);
    assert.equal((await cli(["request", "--hours", "200"], loggedIn())).code, 2);
    assert.equal((await cli(["ocr"], loggedIn())).code, 2);
  });

  test("an app without the endpoints says to update", async () => {
    const old = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const [status, body] = url.pathname === "/v1/hello" ? [200, hello(url.searchParams.get("nonce"))] : [404, { error: "Not found." }];
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => old.listen(0, "127.0.0.1", resolve));
    try {
      const result = await cli(["stats"], { AKTAR_TOKEN: TOKEN, AKTAR_PORT: String((old.address() as AddressInfo).port) });
      assert.equal(result.code, 1);
      assert.match(result.err, /needs a newer Aktar/);
    } finally {
      old.close();
    }
  });
});

describe("check and gif (docs/checks-and-extras.md part 3)", () => {
  test("check prints each result and exits 0 without problems", async () => {
    const result = await cli(["check"], loggedIn());
    assert.equal(result.code, 0);
    assert.match(result.out, /Screenshots: 2 checks/);
    assert.match(result.out, /Warning: Unfinished uploads/);
    assert.match(result.out, /Fix: Add a rule\./);
  });

  test("a problem exits 1, and --json prints the answer", async () => {
    const result = await cli(["check", "Builds", "--json"], loggedIn());
    assert.equal(result.code, 1);
    assert.equal(JSON.parse(result.out).results[0].level, "problem");
  });

  test("a destination that isn't S3 is refused before asking the app", async () => {
    const before = received.length;
    const result = await cli(["check", "Cloud"], loggedIn());
    assert.equal(result.code, 1);
    assert.match(result.err, /S3-compatible/);
    assert.ok(!received.slice(before).some((request) => request.url.includes("/check")));
    assert.equal((await cli(["check", "a", "b"], loggedIn())).code, 2);
  });

  test("gif converts an upload from history", async () => {
    const result = await cli(["gif", OLD_ID], loggedIn());
    assert.equal(result.code, 0);
    assert.match(result.out, /old\.gif/);
    assert.equal((await cli(["gif"], loggedIn())).code, 2);
    assert.equal((await cli(["gif", "nothing-like-this"], loggedIn())).code, 2);
  });
});

describe("Aktar Edge (docs/aktar-edge.md)", () => {
  test("destinations mark the ones with Edge and --json carries it", async () => {
    const first = destinations[0] as Record<string, unknown>;
    first.edge = { url: "https://shots.example.com", mode: "route", version: "1.0.0" };
    try {
      const result = await cli(["destinations"], loggedIn());
      assert.match(result.out, /^\* Screenshots {2}s3 {2}Cloudflare R2 {2}shots {2}D1 {2}edge 1\.0\.0$/m);
      assert.match(result.out, /^ {2}Builds {2}s3 {2}Amazon S3 {2}builds {2}D2$/m);
      const json = JSON.parse((await cli(["destinations", "--json"], loggedIn())).out);
      assert.deepEqual(json[0].edge, { url: "https://shots.example.com", mode: "route", version: "1.0.0" });
    } finally {
      delete first.edge;
    }
  });

  test("views prints the counts, or the app's reason", async () => {
    const result = await cli(["views", OLD_ID], loggedIn());
    assert.equal(result.code, 0);
    assert.match(result.out, /^old\.png {2}12 views, 1 download$/m);
    assert.match(result.out, /^First viewed 2026-12-10 08:30:00 UTC$/m);
    const json = JSON.parse((await cli(["views", OLD_ID, "--json"], loggedIn())).out);
    assert.deepEqual(json, { views: 12, downloads: 1, firstViewedAt: "2026-12-10T08:30:00Z" });
    const none = await cli(["views", BUILD_ID], loggedIn());
    assert.equal(none.code, 1);
    assert.match(none.err, /has no Aktar Edge/);
    assert.equal((await cli(["views"], loggedIn())).code, 2);
  });

  test("upload --downloads sends the limit and refuses what can't go with it", async () => {
    const first = destinations[0] as Record<string, unknown>;
    first.edge = { url: "https://shots.example.com", mode: "route", version: "1.0.0" };
    try {
      received.length = 0;
      const result = await cli(["upload", path.join(dir, "a.png"), "-d", "screenshots", "--downloads", "1"], loggedIn());
      assert.equal(result.code, 0);
      const upload = received.find((request) => request.url.startsWith("/v1/uploads?"));
      assert.ok(upload);
      assert.equal(new URL(upload.url, "http://x").searchParams.get("downloads"), "1");
    } finally {
      delete first.edge;
    }
    const noEdge = await cli(["upload", path.join(dir, "a.png"), "-d", "builds", "--downloads", "3"], loggedIn());
    assert.equal(noEdge.code, 2);
    assert.match(noEdge.err, /"Builds" has no Aktar Edge/);
    for (const extra of [["--downloads", "0"], ["--downloads", "101"], ["--downloads", "2", "--folder", "x"], ["--downloads", "2", "--short"]]) {
      assert.equal((await cli(["upload", path.join(dir, "a.png"), ...extra], loggedIn())).code, 2, extra.join(" "));
    }
    assert.equal((await cli(["upload", "--clipboard", "--downloads", "1"], loggedIn())).code, 2);
  });

  test("upload --page prints the share page's link, or the file's with the reason", async () => {
    const file = path.join(dir, "a.png");
    const result = await cli(["upload", file, "--page"], loggedIn());
    assert.equal(result.code, 0);
    assert.equal(result.out, "https://shots.example.com/2026/09/a.png.html\n");
    const [json] = JSON.parse((await cli(["upload", file, "--page", "--json"], loggedIn())).out);
    assert.equal(json.sharePageUrl, "https://shots.example.com/2026/09/a.png.html");
    assert.equal(json.id, "U-a.png");
    // The file is up all the same: its link is printed, and the exit code says something failed.
    const failed = await cli(["upload", file, "--name", "b.png", "--page"], loggedIn());
    assert.equal(failed.code, 1);
    assert.match(failed.err, /share page couldn't be made.*can't hold pages/);
    assert.match(failed.out, /b\.png\n$/);
    for (const extra of [["--downloads", "2"], ["--short"], ["--format", "markdown"]]) {
      assert.equal((await cli(["upload", file, "--page", ...extra], loggedIn())).code, 2, extra.join(" "));
    }
  });

  test("link --downloads prints the limited link, or the app's reason", async () => {
    const result = await cli(["link", OLD_ID, "--downloads", "3"], loggedIn());
    assert.equal(result.code, 0);
    assert.equal(result.out, "https://shots.example.com/aktar-limited/abcdefghijklmnopqrstuv/old.png#3\n");
    const json = JSON.parse((await cli(["link", OLD_ID, "--downloads", "1", "--json"], loggedIn())).out);
    assert.deepEqual(json, { url: "https://shots.example.com/aktar-limited/abcdefghijklmnopqrstuv/old.png#1", downloads: 1 });
    const none = await cli(["link", BUILD_ID, "--downloads", "1"], loggedIn());
    assert.equal(none.code, 1);
    assert.match(none.err, /has no Aktar Edge/);
    assert.equal((await cli(["link", OLD_ID], loggedIn())).code, 2);
    assert.equal((await cli(["link", OLD_ID, "--downloads", "500"], loggedIn())).code, 2);
  });

  test("link --expires asks for a link that long, over 7 days only with Edge", async () => {
    const first = destinations[0] as Record<string, unknown>;
    first.edge = { url: "https://shots.example.com", mode: "route", version: "1.0.0" };
    try {
      const result = await cli(["link", OLD_ID, "--expires", "30d"], loggedIn());
      assert.equal(result.code, 0);
      assert.equal(result.out, `https://shots.example.com/_aktar/s/token/2026/09/old.png?in=${30 * 86400}\n`);
      const json = JSON.parse((await cli(["link", OLD_ID, "--expires", "1y", "--json"], loggedIn())).out);
      assert.equal(json.url, `https://shots.example.com/_aktar/s/token/2026/09/old.png?in=${365 * 86400}`);
      assert.equal(json.expiresAt, "2027-01-12T12:00:00Z");
    } finally {
      delete first.edge;
    }
    const short = await cli(["link", BUILD_ID, "--expires", "12h"], loggedIn());
    assert.equal(short.code, 0);
    assert.match(short.out, /\?in=43200$/m);
    const long = await cli(["link", BUILD_ID, "--expires", "30d"], loggedIn());
    assert.equal(long.code, 2);
    assert.match(long.err, /over 7 days need Aktar Edge/);
    assert.equal((await cli(["link", OLD_ID, "--expires", "7d", "--downloads", "1"], loggedIn())).code, 2);
    assert.equal((await cli(["link", OLD_ID, "--expires", "soon"], loggedIn())).code, 2);
  });

  test("linkSeconds reads durations and dates", () => {
    const now = new Date(2026, 11, 13, 12, 0, 0);
    assert.equal(linkSeconds("30m", now), 1800);
    assert.equal(linkSeconds("7", now), 7 * 86400);
    assert.equal(linkSeconds("1y", now), 365 * 86400);
    assert.equal(linkSeconds("2026-12-14", now), 36 * 3600 - 1);
    assert.throws(() => linkSeconds("2026-12-01", now), /in the past/);
    assert.throws(() => linkSeconds("2026-02-30", now), /must be like/);
    assert.throws(() => linkSeconds("0d", now), /at least a minute/);
    assert.throws(() => linkSeconds("2101-01-01", now), /past 2100/);
    assert.throws(() => linkSeconds("100y", now), /past 2100/);
  });
});

describe("Aktar Edge comments (docs/aktar-edge.md E4)", () => {
  test("comments prints the state, reactions and comments", async () => {
    const result = await cli(["comments", OLD_ID], loggedIn());
    assert.equal(result.code, 0);
    assert.match(result.out, /^old\.png {2}comments and reactions on$/m);
    assert.match(result.out, /^Comments are checked by rate limits only\.$/m);
    assert.match(result.out, /^Reactions: 👍 3 {2}🎉 1$/m);
    assert.match(result.out, /^7 {2}Ayşe {2}2026-12-12 09:15:00 UTC\n {2}Nice shot\n {2}Thanks$/m);
    assert.match(result.out, /^9 {2}Anonymous {2}2026-12-13 18:02:30 UTC\n {2}Where is this\?$/m);
    const json = JSON.parse((await cli(["comments", OLD_ID, "--json"], loggedIn())).out);
    assert.equal(json.comments.length, 2);
    assert.equal(json.reactions["👍"], 3);
  });

  test("--on and --off turn them on and off, --delete deletes one", async () => {
    received.length = 0;
    assert.match((await cli(["comments", OLD_ID, "--off"], loggedIn())).out, /comments and reactions off$/m);
    assert.match((await cli(["comments", OLD_ID, "--on"], loggedIn())).out, /comments and reactions on$/m);
    const deleted = await cli(["comments", OLD_ID, "--delete", "7"], loggedIn());
    assert.equal(deleted.code, 0);
    assert.match(deleted.out, /^Deleted comment 7\.$/m);
    assert.ok(received.some((request) => request.url === `/v1/uploads/${OLD_ID}/comments/7`));
    assert.deepEqual(JSON.parse((await cli(["comments", OLD_ID, "--delete", "7", "--json"], loggedIn())).out), { ok: true });
  });

  test("refuses bad options and prints the app's reason", async () => {
    assert.equal((await cli(["comments"], loggedIn())).code, 2);
    assert.equal((await cli(["comments", OLD_ID, "--on", "--off"], loggedIn())).code, 2);
    assert.equal((await cli(["comments", OLD_ID, "--on", "--delete", "7"], loggedIn())).code, 2);
    assert.equal((await cli(["comments", OLD_ID, "--delete", "abc"], loggedIn())).code, 2);
    const none = await cli(["comments", BUILD_ID], loggedIn());
    assert.equal(none.code, 1);
    assert.match(none.err, /has no Aktar Edge/);
  });
});

describe("terminal output", () => {
  test("the progress bar fills with the fraction and stays plain without a terminal", () => {
    const io = { env: {} } as unknown as IO;
    const plainPaint = painter(io, new PassThrough());
    assert.equal(progressBar(0.5, plainPaint), `${"━".repeat(10)}${"━".repeat(10)}  50%`);
    assert.equal(progressBar(2, plainPaint), `${"━".repeat(20)} 100%`);
    const colored = painter(io, Object.assign(new PassThrough(), { isTTY: true }));
    assert.match(progressBar(0.25, colored), /\u001b\[34m━{5}\u001b\[0m/);
    const noColor = painter({ env: { NO_COLOR: "1" } } as unknown as IO, Object.assign(new PassThrough(), { isTTY: true }));
    assert.equal(noColor.accent("x"), "x");
  });
});
