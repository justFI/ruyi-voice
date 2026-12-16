#!/usr/bin/env node
const http = require("node:http");
const readline = require("node:readline");
const {
  defaultControlFilePath,
  readControlInfo,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
} = require("./control-server");
const pkg = require("../package.json");

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];

const TOOLS = [
  {
    name: "ruyi_execute",
    description:
      "Execute a natural language desktop control command (Chinese or English) in the running Ruyi app. Uses the same execution pipeline as Ruyi's voice/text bar and returns the final outcome and step-by-step trace.",
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description:
            "Natural language instruction in Chinese or English, e.g. '打开浏览器', '向下滚动', 'open calculator'.",
        },
        timeoutMs: {
          type: "number",
          description: `Optional execution timeout in milliseconds (default ${DEFAULT_TIMEOUT_MS}, max ${MAX_TIMEOUT_MS}).`,
        },
        interrupt: {
          type: "boolean",
          description:
            "If true, interrupts any currently running Ruyi task before executing this command. Default false.",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "ruyi_status",
    description:
      "Check whether the Ruyi desktop app is running, its current busy/voice state, active provider/model (without secrets), active task, and recent command history.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "ruyi_stop",
    description:
      "Stop any currently running task or voice session in the Ruyi desktop app.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

function notRunningError(detail = "") {
  const suffix = detail ? ` (${detail})` : "";
  return new Error(
    `Ruyi desktop app is not running or its local control channel is unreachable${suffix}. Please start Ruyi first (launch Ruyi.app or run \`npm start\` in ruyi-voice), then try again.`,
  );
}

function requestControl(
  method,
  pathname,
  body,
  { controlFile = defaultControlFilePath(), timeoutMs = 15000 } = {},
) {
  let info;
  try {
    info = readControlInfo(controlFile);
  } catch {
    info = null;
  }
  if (!info) {
    return Promise.reject(notRunningError("control file not found"));
  }

  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = {
      Authorization: `Bearer ${info.token}`,
    };
    if (payload !== null) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(payload);
    }

    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: info.port,
        path: pathname,
        method,
        headers,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode || 0, data: parsed, raw: text });
        });
      },
    );

    req.on("timeout", () => {
      req.destroy(new Error(`Control request timed out after ${timeoutMs}ms`));
    });
    req.on("error", (err) => {
      if (
        err &&
        ["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EHOSTUNREACH"].includes(
          err.code,
        )
      ) {
        reject(notRunningError(err.code));
      } else {
        reject(err);
      }
    });

    if (payload !== null) req.write(payload);
    req.end();
  });
}

function formatExecuteText(data) {
  const lines = [];
  const statusLabel = data.status || (data.ok ? "done" : "error");
  lines.push(`Status: ${statusLabel}`);
  if (data.command) lines.push(`Command: ${data.command}`);
  if (data.outcome) lines.push(`Outcome: ${data.outcome}`);
  if (data.error) lines.push(`Error: ${data.error}`);
  if (typeof data.durationMs === "number") {
    lines.push(`Duration: ${data.durationMs}ms`);
  }
  if (Array.isArray(data.steps) && data.steps.length) {
    lines.push("Trace:");
    for (let i = 0; i < data.steps.length; i++) {
      lines.push(`  ${i + 1}. ${data.steps[i]}`);
    }
  }
  return lines.join("\n");
}

function createMcpHandler({
  controlFile = defaultControlFilePath(),
  request = requestControl,
} = {}) {
  async function callTool(name, args = {}) {
    if (name === "ruyi_status") {
      try {
        const res = await request("GET", "/status", undefined, {
          controlFile,
          timeoutMs: 5000,
        });
        if (!res.data?.ok) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: res.data?.error || `Unexpected status (${res.status})`,
              },
            ],
          };
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(res.data.status, null, 2),
            },
          ],
        };
      } catch (e) {
        return {
          isError: true,
          content: [{ type: "text", text: e.message }],
        };
      }
    }

    if (name === "ruyi_stop") {
      try {
        const res = await request("POST", "/stop", {}, { controlFile });
        if (!res.data?.ok) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: res.data?.error || `Failed to stop (${res.status})`,
              },
            ],
          };
        }
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(res.data, null, 2),
            },
          ],
        };
      } catch (e) {
        return {
          isError: true,
          content: [{ type: "text", text: e.message }],
        };
      }
    }

    if (name === "ruyi_execute") {
      const command =
        typeof args.command === "string" ? args.command.trim() : "";
      if (!command) {
        return {
          isError: true,
          content: [
            { type: "text", text: "Missing required 'command' string." },
          ],
        };
      }
      const rawTimeout = Number(args.timeoutMs);
      const timeoutMs =
        Number.isFinite(rawTimeout) && rawTimeout > 0
          ? Math.min(MAX_TIMEOUT_MS, Math.max(1000, Math.round(rawTimeout)))
          : DEFAULT_TIMEOUT_MS;

      try {
        const res = await request(
          "POST",
          "/execute",
          {
            command,
            timeoutMs,
            interrupt: Boolean(args.interrupt),
          },
          {
            controlFile,
            timeoutMs: timeoutMs + 5000,
          },
        );
        const data = res.data || {
          ok: false,
          status: "error",
          error: res.raw || `HTTP ${res.status}`,
        };
        return {
          isError: !data.ok,
          content: [{ type: "text", text: formatExecuteText(data) }],
        };
      } catch (e) {
        return {
          isError: true,
          content: [{ type: "text", text: e.message }],
        };
      }
    }

    return {
      isError: true,
      content: [{ type: "text", text: `Unknown tool: ${name}` }],
    };
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") {
      return {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid Request" },
      };
    }

    const { id, method, params } = msg;
    const isNotification = id === undefined || id === null;

    if (
      method === "notifications/initialized" ||
      method?.startsWith("notifications/")
    ) {
      return null;
    }

    if (method === "initialize") {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
        ? requested
        : SUPPORTED_PROTOCOL_VERSIONS[0];
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: {
            name: "ruyi-mcp",
            version: pkg.version || "0.6.3",
          },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: TOOLS },
      };
    }

    if (method === "tools/call") {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      const result = await callTool(toolName, toolArgs);
      return {
        jsonrpc: "2.0",
        id,
        result,
      };
    }

    if (isNotification) return null;

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  return { handleMessage, callTool };
}

function startStdioServer({
  input = process.stdin,
  output = process.stdout,
  controlFile = defaultControlFilePath(),
} = {}) {
  const { handleMessage } = createMcpHandler({ controlFile });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });

  const write = (obj) => {
    if (!obj) return;
    output.write(JSON.stringify(obj) + "\n");
  };

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      write({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }
    handleMessage(msg)
      .then(write)
      .catch((e) => {
        if (msg?.id !== undefined && msg?.id !== null) {
          write({
            jsonrpc: "2.0",
            id: msg.id,
            error: {
              code: -32603,
              message: e?.message || "Internal error",
            },
          });
        }
      });
  });

  return rl;
}

if (require.main === module) {
  startStdioServer();
}

module.exports = {
  TOOLS,
  createMcpHandler,
  requestControl,
  startStdioServer,
  formatExecuteText,
};
