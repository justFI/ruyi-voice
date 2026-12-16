const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const test = require("node:test");

const {
  createControlServer,
  readControlInfo,
} = require("../app/control-server");
const { createMcpHandler, startStdioServer } = require("../app/mcp");

function tempControlFile(name = "control.json") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ruyi-mcp-test-"));
  return { dir, file: path.join(dir, name) };
}

test("control server enforces bearer auth and serves status, execute, and stop", async () => {
  const { dir, file } = tempControlFile();
  const seen = [];
  const server = createControlServer({
    controlFile: file,
    token: "secret-test-token",
    getStatus: () => ({
      running: true,
      busy: false,
      voice: false,
      provider: "deepseek",
      configured: true,
    }),
    executeCommand: async (command, opts) => {
      seen.push({ command, opts });
      return {
        ok: true,
        httpStatus: 200,
        id: "task-1",
        status: "done",
        command,
        outcome: "已打开浏览器",
        steps: ["⌨ 指令：「" + command + "」", "🚀 打开应用：browser"],
        durationMs: 42,
      };
    },
    stopCommand: () => ({ stopped: true, wasActive: false }),
  });

  try {
    const { port } = await server.start();
    const info = readControlInfo(file);
    assert.equal(info.port, port);
    assert.equal(info.token, "secret-test-token");

    const unauth = await fetch(`http://127.0.0.1:${port}/status`);
    assert.equal(unauth.status, 401);

    const wrong = await fetch(`http://127.0.0.1:${port}/status`, {
      headers: { Authorization: "Bearer wrong" },
    });
    assert.equal(wrong.status, 401);

    const statusRes = await fetch(`http://127.0.0.1:${port}/status`, {
      headers: { Authorization: "Bearer secret-test-token" },
    });
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.ok, true);
    assert.equal(statusJson.status.provider, "deepseek");

    const emptyRes = await fetch(`http://127.0.0.1:${port}/execute`, {
      method: "POST",
      headers: {
        Authorization: "Bearer secret-test-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ command: "   " }),
    });
    assert.equal(emptyRes.status, 400);

    const execRes = await fetch(`http://127.0.0.1:${port}/execute`, {
      method: "POST",
      headers: {
        Authorization: "Bearer secret-test-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ command: "打开浏览器", timeoutMs: 5000 }),
    });
    assert.equal(execRes.status, 200);
    const execJson = await execRes.json();
    assert.equal(execJson.ok, true);
    assert.equal(execJson.outcome, "已打开浏览器");
    assert.deepEqual(execJson.steps, [
      "⌨ 指令：「打开浏览器」",
      "🚀 打开应用：browser",
    ]);
    assert.equal(seen[0].opts.timeoutMs, 5000);

    const stopRes = await fetch(`http://127.0.0.1:${port}/stop`, {
      method: "POST",
      headers: { Authorization: "Bearer secret-test-token" },
    });
    assert.equal(stopRes.status, 200);
    const stopJson = await stopRes.json();
    assert.equal(stopJson.stopped, true);
  } finally {
    await server.close();
    assert.equal(fs.existsSync(file), false);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP stdio server handles initialize, tools/list, and tool calls end-to-end", async () => {
  const { dir, file } = tempControlFile();
  const server = createControlServer({
    controlFile: file,
    getStatus: () => ({
      running: true,
      busy: false,
      voice: false,
      provider: "trial",
      configured: true,
    }),
    executeCommand: async (command) => ({
      ok: true,
      httpStatus: 200,
      id: "task-2",
      status: "done",
      command,
      outcome: "Scrolled down",
      steps: ["⌨ 指令：「" + command + "」", "↕ 向下滚动 5"],
      durationMs: 15,
    }),
    stopCommand: () => ({ stopped: true, wasActive: true }),
  });

  const input = new PassThrough();
  const output = new PassThrough();
  const lines = [];
  let buffer = "";
  output.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    const parts = buffer.split("\n");
    buffer = parts.pop();
    for (const part of parts) {
      if (part.trim()) lines.push(JSON.parse(part));
    }
  });

  const rl = startStdioServer({ input, output, controlFile: file });

  async function rpc(msg) {
    const before = lines.length;
    input.write(JSON.stringify(msg) + "\n");
    while (lines.length === before) {
      await new Promise((r) => setTimeout(r, 5));
    }
    return lines[lines.length - 1];
  }

  try {
    await server.start();

    const init = await rpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05" },
    });
    assert.equal(init.result.serverInfo.name, "ruyi-mcp");
    assert.equal(init.result.protocolVersion, "2024-11-05");

    // Notification should produce no reply
    input.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) +
        "\n",
    );

    const list = await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = list.result.tools.map((t) => t.name);
    assert.deepEqual(names, ["ruyi_execute", "ruyi_status", "ruyi_stop"]);

    const status = await rpc({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "ruyi_status", arguments: {} },
    });
    assert.equal(status.result.isError, undefined);
    assert.match(status.result.content[0].text, /"provider": "trial"/);

    const exec = await rpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "ruyi_execute", arguments: { command: "向下滚动" } },
    });
    assert.equal(exec.result.isError, false);
    assert.match(exec.result.content[0].text, /Outcome: Scrolled down/);
    assert.match(exec.result.content[0].text, /↕ 向下滚动 5/);

    const stopped = await rpc({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "ruyi_stop", arguments: {} },
    });
    assert.match(stopped.result.content[0].text, /"stopped": true/);
  } finally {
    rl.close();
    input.end();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MCP returns a clear error when Ruyi is not running", async () => {
  const { dir, file } = tempControlFile();
  const { callTool } = createMcpHandler({ controlFile: file });

  try {
    const missing = await callTool("ruyi_execute", { command: "打开浏览器" });
    assert.equal(missing.isError, true);
    assert.match(missing.content[0].text, /Ruyi desktop app is not running/);

    // Stale control file pointing to an unused port
    fs.writeFileSync(
      file,
      JSON.stringify({ port: 1, token: "stale", pid: 999999 }),
    );
    const stale = await callTool("ruyi_status", {});
    assert.equal(stale.isError, true);
    assert.match(stale.content[0].text, /Ruyi desktop app is not running/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
