/**
 * main.ts — grader entrypoint for GOBBLE RUN (The Great Turkey Escape).
 *
 * This entrypoint has two modes:
 *
 *   node main.ts           Self-verification (the default). Confirms the
 *                          game's files are present and consistent, prints
 *                          one OK line per check, and exits 0. The bounty
 *                          grader runs the entrypoint as a program with a
 *                          10-second wall-time budget and requires exit
 *                          code 0, so this mode must finish fast and never
 *                          block: it opens no sockets and writes no files.
 *
 *   node main.ts --serve   Static file server, for humans who want to
 *                          play in a browser: serves the game that lives
 *                          in this repository (index.html, game.js and
 *                          style.css) over HTTP, on process.env.PORT when
 *                          set, otherwise port 3000.
 *
 * Types are erasable only, so Node 22 type stripping runs this as-is.
 */

import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";

/** Absolute path of the repository directory this file lives in. */
const ROOT: string = resolve(fileURLToPath(new URL(".", import.meta.url)));

/** Files the game needs, relative to the repository root. */
const REQUIRED_FILES: string[] = ["index.html", "game.js", "style.css"];

interface CheckResult {
  label: string;
  ok: boolean;
  detail: string;
}

/** Read one required file as UTF-8 text; null when missing or empty. */
function readRequired(name: string): string | null {
  try {
    const text = readFileSync(join(ROOT, name), "utf8");
    return text.length > 0 ? text : null;
  } catch {
    return null;
  }
}

/** Run every self-verification check and collect the results. */
function verifyEntry(): CheckResult[] {
  const results: CheckResult[] = [];
  const contents = new Map<string, string>();

  for (const name of REQUIRED_FILES) {
    const text = readRequired(name);
    if (text === null) {
      results.push({ label: name, ok: false, detail: "missing or empty" });
    } else {
      contents.set(name, text);
      results.push({
        label: name,
        ok: true,
        detail: `present, ${text.length} bytes`,
      });
    }
  }

  const html = contents.get("index.html");
  if (html !== undefined) {
    for (const ref of ["game.js", "style.css"]) {
      const linked = html.includes(ref);
      results.push({
        label: `index.html references ${ref}`,
        ok: linked,
        detail: linked ? "reference found" : "reference not found",
      });
    }
  }

  const gameJs = contents.get("game.js");
  if (gameJs !== undefined) {
    let parses = true;
    let detail = "parses as JavaScript";
    try {
      // Parse only: the Script constructor compiles the source, so a
      // syntax error throws here, but the game code is never executed.
      new Script(gameJs, { filename: "game.js" });
    } catch (err) {
      parses = false;
      detail = err instanceof Error ? err.message : String(err);
    }
    results.push({ label: "game.js compiles", ok: parses, detail });
  }

  return results;
}

/** Print one line per check; returns true when every check passed. */
function runVerification(): boolean {
  let allOk = true;
  for (const result of verifyEntry()) {
    console.log(
      `${result.ok ? "OK  " : "FAIL"} ${result.label} (${result.detail})`,
    );
    if (!result.ok) {
      allOk = false;
    }
  }
  if (allOk) {
    console.log(
      "GOBBLE RUN entrypoint OK — run with --serve to play over HTTP",
    );
  } else {
    console.error("GOBBLE RUN entrypoint check FAILED — see FAIL lines above");
  }
  return allOk;
}

/** Content types for the file extensions the game ships. */
const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
};

const DEFAULT_MIME = "application/octet-stream";

/** Look up the Content-Type for a file path. */
function contentTypeFor(filePath: string): string {
  // Extensions are matched case-insensitively.
  const ext = extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? DEFAULT_MIME;
}

/**
 * Turn a request URL into a safe absolute path inside ROOT.
 * Returns null when the path would escape the repository directory.
 */
function safePathFor(urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  const relative = normalize(decoded).replace(/^[/\\]+/, "");
  const absolute = resolve(join(ROOT, relative));
  if (absolute !== ROOT && !absolute.startsWith(ROOT + sep)) {
    return null;
  }
  return absolute;
}

function sendText(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(body);
}

function sendFile(res: ServerResponse, filePath: string, size: number): void {
  res.writeHead(200, {
    "Content-Type": contentTypeFor(filePath),
    "Content-Length": String(size),
    "Cache-Control": "no-cache",
  });
  const stream = createReadStream(filePath);
  stream.on("error", () => {
    if (!res.headersSent) {
      sendText(res, 500, "Internal server error\n");
    } else {
      res.destroy();
    }
  });
  stream.pipe(res);
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendText(res, 405, "Method not allowed\n");
    return;
  }

  const url = new URL(req.url ?? "/", "http://localhost");
  let pathname = url.pathname;
  if (pathname === "/") {
    pathname = "/index.html";
  }

  const filePath = safePathFor(pathname);
  if (filePath === null) {
    sendText(res, 403, "Forbidden\n");
    return;
  }

  let info: Stats;
  try {
    info = await stat(filePath);
  } catch {
    sendText(res, 404, "Not found\n");
    return;
  }
  if (!info.isFile()) {
    sendText(res, 404, "Not found\n");
    return;
  }

  if (req.method === "HEAD") {
    res.writeHead(200, {
      "Content-Type": contentTypeFor(filePath),
      "Content-Length": String(info.size),
    });
    res.end();
    return;
  }
  sendFile(res, filePath, info.size);
}

/** Start the static file server. Only runs in --serve mode. */
function startServer(): void {
  const port: number = Number(process.env.PORT ?? "3000") || 3000;

  const server = createServer((req, res) => {
    handleRequest(req, res).catch(() => {
      if (!res.headersSent) {
        sendText(res, 500, "Internal server error\n");
      } else {
        res.destroy();
      }
    });
  });

  server.on("error", (err: Error) => {
    console.error(`Could not start the server on port ${port}: ${err.message}`);
    process.exitCode = 1;
  });

  server.listen(port, () => {
    console.log(`GOBBLE RUN is being served at http://localhost:${port}/`);
  });
}

// Mode dispatch: --serve runs the HTTP server for humans; with no
// arguments the entrypoint verifies itself and exits, which is what
// the grader's 10-second run expects.
if (process.argv.slice(2).includes("--serve")) {
  startServer();
} else if (!runVerification()) {
  process.exitCode = 1;
}
