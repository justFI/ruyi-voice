const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;

function defaultControlFilePath(userDataDir = "") {
  if (process.env.RUYI_CONTROL_FILE) return process.env.RUYI_CONTROL_FILE;
  if (userDataDir && userDataDir.startsWith(os.tmpdir())) {
    return path.join(userDataDir, "control.json");
  }
  return path.join(os.homedir(), ".ruyi", "control.json");
}

function readControlInfo(controlFile = defaultControlFilePath()) {
  if (!fs.existsSync(controlFile)) return null;
  const raw = fs.readFileSync(controlFile, "utf8");
  const data = JSON.parse(raw);
  if (
    !data ||
    typeof data.port !== "number" ||
    data.port <= 0 ||
    typeof data.token !== "string" ||
    !data.token
  ) {
    return null;
  }
  return data;
}

function safeTokenEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") {
    return false;
  }
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(Error("Request body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(Error("Invalid JSON body"), { status: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

/**
 * Starts the local 127.0.0.1 HTTP control server with bearer token auth
 * and writes discovery metadata to `controlFile`.
 */
function createControlServer({
  getStatus,
  executeCommand,
  stopCommand,
  controlFile = defaultControlFilePath(),
  port = Number(process.env.RUYI_CONTROL_PORT) || 0,
  token = process.env.RUYI_CONTROL_TOKEN ||
    crypto.randomBytes(32).toString("hex"),
} = {}) {
  let server = null;
  let boundPort = null;

  function writeDiscovery(actualPort) {
    const dir = path.dirname(controlFile);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      controlFile,
      JSON.stringify({
        port: actualPort,
        token,
        pid: process.pid,
        startedAt: Date.now(),
      }),
      { mode: 0o600 },
    );
  }

  function removeDiscovery() {
    try {
      if (!fs.existsSync(controlFile)) return;
      const current = JSON.parse(fs.readFileSync(controlFile, "utf8"));
      if (current?.pid === process.pid) {
        fs.unlinkSync(controlFile);
      }
    } catch {}
  }

  async function handleRequest(req, res) {
    const auth = req.headers.authorization || "";
    const provided = auth.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!safeTokenEqual(provided, token)) {
      return sendJson(res, 401, { ok: false, error: "Unauthorized" });
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");

    if (req.method === "GET" && url.pathname === "/status") {
      const status = await getStatus();
      return sendJson(res, 200, { ok: true, status });
    }

    if (req.method === "POST" && url.pathname === "/stop") {
      const result = await stopCommand();
      return sendJson(res, 200, { ok: true, ...result });
    }

    if (req.method === "POST" && url.pathname === "/execute") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendJson(res, e.status || 400, {
          ok: false,
          error: e.message,
        });
      }

      const command =
        typeof body.command === "string" ? body.command.trim() : "";
      if (!command) {
        return sendJson(res, 400, {
          ok: false,
          error: "Missing non-empty 'command' string.",
        });
      }

      const rawTimeout = Number(body.timeoutMs);
      const timeoutMs =
        Number.isFinite(rawTimeout) && rawTimeout > 0
          ? Math.min(MAX_TIMEOUT_MS, Math.max(1000, Math.round(rawTimeout)))
          : DEFAULT_TIMEOUT_MS;

      try {
        const result = await executeCommand(command, {
          timeoutMs,
          interrupt: Boolean(body.interrupt),
        });
        const httpStatus = result.httpStatus || (result.ok ? 200 : 500);
        const { httpStatus: _omit, ...payload } = result;
        return sendJson(res, httpStatus, payload);
      } catch (e) {
        return sendJson(res, e.status || 500, {
          ok: false,
          status: "error",
          error: e.message || "Execution failed",
        });
      }
    }

    return sendJson(res, 404, { ok: false, error: "Not found" });
  }

  async function start() {
    if (server) return { port: boundPort, controlFile };
    server = http.createServer((req, res) => {
      handleRequest(req, res).catch((e) => {
        if (!res.headersSent) {
          sendJson(res, 500, {
            ok: false,
            error: e?.message || "Internal server error",
          });
        }
      });
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.removeListener("error", reject);
        boundPort = server.address().port;
        resolve();
      });
    });

    writeDiscovery(boundPort);
    return { port: boundPort, controlFile };
  }

  async function close() {
    removeDiscovery();
    if (!server) return;
    const s = server;
    server = null;
    boundPort = null;
    await new Promise((resolve) => s.close(() => resolve()));
  }

  return {
    start,
    close,
    get port() {
      return boundPort;
    },
    controlFile,
  };
}

module.exports = {
  createControlServer,
  defaultControlFilePath,
  readControlInfo,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
};
