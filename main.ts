/**
 * main.ts — grader entrypoint for GOBBLE RUN (The Great Turkey Escape).
 *
 * This is a small, dependency-free static file server. It serves the
 * static game that lives in this repository (index.html, game.js and
 * style.css) over HTTP so the game can be opened in a browser.
 *
 * Run with:  node main.ts
 * Port:      process.env.PORT when set, otherwise 3000.
 * Types are erasable only, so Node 22 type stripping runs this as-is.
 */

import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Absolute path of the repository directory this file lives in. */
const ROOT: string = resolve(fileURLToPath(new URL(".", import.meta.url)));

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
