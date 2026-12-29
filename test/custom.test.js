const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  CustomOpenAI,
  buildOpenCodeHeaders,
  fetchCustomModels,
  customModelsFilter,
  isOpenCodeUrl,
} = require("../app/custom");
const { version: APP_VERSION } = require("../package.json");
const { saveConfig, readKey, credentials } = require("../app/providers");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from("enc:" + text, "utf8"),
  decryptString: (buf) => {
    const s = buf.toString("utf8");
    return s.startsWith("enc:") ? s.slice(4) : s;
  },
};

test("custom provider saves base URL and allows optional API key", () => {
  const noKey = saveConfig(
    {},
    {
      provider: "custom",
      model: "cursor/gemini-4-hydrogen@300k",
      customUrl: "http://127.0.0.1:3425/v1/",
      key: "",
      preferences: "",
      language: "zh-Hans",
    },
    storage,
    {},
  );
  assert.equal(noKey.provider, "custom");
  assert.equal(noKey.customUrl, "http://127.0.0.1:3425/v1");
  assert.equal(noKey.models.custom, "cursor/gemini-4-hydrogen@300k");
  assert.equal(readKey("custom", noKey, storage, {}), "");
  assert.deepEqual(credentials(noKey, {}).custom, { saved: false, env: null });

  const withKey = saveConfig(
    noKey,
    {
      provider: "custom",
      model: "cursor/gemini-4-neon@300k",
      customUrl: "http://127.0.0.1:3425/v1",
      key: "magpie-local-token",
      preferences: "",
      language: "zh-Hans",
    },
    storage,
    {},
  );
  assert.equal(readKey("custom", withKey, storage, {}), "magpie-local-token");
  assert.deepEqual(credentials(withKey, {}).custom, { saved: true, env: null });

  assert.throws(
    () =>
      saveConfig(
        {},
        {
          provider: "custom",
          model: "cursor/gemini-4-hydrogen@300k",
          customUrl: "ftp://invalid",
          key: "",
          preferences: "",
        },
        storage,
        {},
      ),
    /Custom OpenAI Base URL/,
  );
});

test("fetchCustomModels filters image+tool models and omits auth header without key", async () => {
  const seen = [];
  const models = await fetchCustomModels(
    "http://127.0.0.1:3425/v1/",
    "",
    async (url, init) => {
      seen.push({ url, init });
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "cursor/gemini-4-hydrogen@300k",
              architecture: { input_modalities: ["text", "image"] },
              supported_parameters: ["tools"],
            },
            {
              id: "cursor/gpt-5.4-mini",
              modalities: { input: ["text", "image"], output: ["text"] },
              tags: ["tool-use"],
            },
            {
              id: "text-only-model",
              architecture: { input_modalities: ["text"] },
              supported_parameters: ["tools"],
            },
            {
              id: "vision-no-tools",
              architecture: { input_modalities: ["text", "image"] },
              supported_parameters: ["temperature"],
            },
            {
              id: "cursor/gemini-4-neon@300k:batch",
              architecture: { input_modalities: ["text", "image"] },
              supported_parameters: ["tools"],
            },
          ],
        }),
        { status: 200 },
      );
    },
  );

  assert.equal(seen[0].url, "http://127.0.0.1:3425/v1/models");
  assert.equal(seen[0].init.headers.Authorization, undefined);
  assert.deepEqual(
    models.map((m) => m.id),
    ["cursor/gemini-4-hydrogen@300k", "cursor/gpt-5.4-mini"],
  );

  // Generic /models list without capability metadata falls back to including all non-batch models
  const plain = customModelsFilter([{ id: "gpt-4o" }, { id: "gpt-4o-batch" }]);
  assert.deepEqual(
    plain.map((m) => m.id),
    ["gpt-4o"],
  );
});

test("CustomOpenAI sends screenshots and executes desktop tools without an API key", async () => {
  const requests = [];
  const actions = [];
  const answers = [];
  const errors = [];

  const responses = [
    {
      choices: [
        {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify({
                    steps: [{ action: "click", x: 100, y: 200 }],
                  }),
                },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        {
          message: { role: "assistant", content: "已点击目标。" },
        },
      ],
    },
  ];

  const client = new CustomOpenAI(
    "",
    {
      model: "cursor/gemini-4-hydrogen@300k",
      customUrl: "http://127.0.0.1:3425/v1",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      trace() {},
      frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
      act: async (steps) => {
        actions.push(steps);
        return "Executed";
      },
      done: (msg) => answers.push(msg),
      error: (msg) => errors.push(msg),
    },
    async (url, init) => {
      requests.push({
        url,
        headers: init.headers,
        body: JSON.parse(init.body),
      });
      return new Response(JSON.stringify(responses.shift()), { status: 200 });
    },
  );

  await client.ask("点击左上角");
  assert.equal(requests.length, 2);
  assert.equal(requests[0].url, "http://127.0.0.1:3425/v1/chat/completions");
  assert.equal(requests[0].headers.Authorization, undefined);
  assert.equal(requests[0].body.model, "cursor/gemini-4-hydrogen@300k");
  assert.deepEqual(actions, [[{ action: "click", x: 100, y: 200 }]]);
  assert.deepEqual(answers, ["已点击目标。"]);
  assert.deepEqual(errors, []);
});

test("customModelsFilter supports OpenCode Go MIME modalities, capabilities, and skips deprecated/non-chat", () => {
  assert.equal(
    isOpenCodeUrl("https://opencode.ai/inference/go/openai/v1"),
    true,
  );
  assert.equal(isOpenCodeUrl("https://api.opencode.ai/v1"), true);
  assert.equal(isOpenCodeUrl("https://api.openai.com/v1"), false);
  assert.equal(isOpenCodeUrl("not-a-url"), false);

  const headers = buildOpenCodeHeaders("ses_abc123", "1.2.3");
  assert.deepEqual(headers, {
    "User-Agent": "Ruyi/1.2.3",
    "x-opencode-session": "ses_abc123",
  });

  const filtered = customModelsFilter([
    {
      id: "mimo-v2.6-flash",
      type: "chat",
      status: "active",
      modalities: { input: ["text/plain", "image/jpeg", "audio/wav"] },
      capabilities: { tools: { supported: true } },
    },
    {
      id: "deepseek-v4.1-flash",
      type: "language",
      capabilities: {
        vision: { supported: true },
        tools: { supported: true },
      },
    },
    {
      id: "old-deprecated-model",
      type: "chat",
      status: "deprecated",
      modalities: { input: ["image/png"] },
      capabilities: { tools: { supported: true } },
    },
    {
      id: "embedding-model",
      type: "embedding",
      modalities: { input: ["image/jpeg"] },
      capabilities: { tools: { supported: true } },
    },
    {
      id: "no-tools-model",
      type: "chat",
      modalities: { input: ["image/jpeg"] },
      capabilities: { tools: { supported: false } },
    },
  ]);

  assert.deepEqual(filtered, [
    { id: "deepseek-v4.1-flash", audio: false },
    { id: "mimo-v2.6-flash", audio: true },
  ]);
});

test("CustomOpenAI and fetchCustomModels attach OpenCode headers for opencode.ai endpoints", async () => {
  const modelReqs = [];
  await fetchCustomModels(
    "https://opencode.ai/inference/go/openai/v1",
    "oc-key",
    async (url, init) => {
      modelReqs.push({ url, headers: init.headers });
      return new Response(
        JSON.stringify({ data: [{ id: "mimo-v2.6-flash" }] }),
        {
          status: 200,
        },
      );
    },
  );
  assert.equal(modelReqs[0].headers["User-Agent"], "Ruyi/" + APP_VERSION);
  assert.equal(modelReqs[0].headers.Authorization, "Bearer oc-key");

  const chatReqs = [];
  const client = new CustomOpenAI(
    "oc-key",
    {
      model: "mimo-v2.6-flash",
      customUrl: "https://opencode.ai/inference/go/openai/v1",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      trace() {},
      frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
      act: async () => "Executed",
      done() {},
      error() {},
    },
    async (url, init) => {
      chatReqs.push({ url, headers: init.headers });
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "你好！" } }],
        }),
        { status: 200 },
      );
    },
  );

  await client.ask("你好");
  await client.ask("再说一次你好");

  assert.equal(chatReqs.length, 2);
  assert.equal(chatReqs[0].headers["User-Agent"], "Ruyi/" + APP_VERSION);
  assert.match(chatReqs[0].headers["x-opencode-session"], /^ses_[0-9a-f]{32}$/);
  assert.equal(
    chatReqs[0].headers["x-opencode-session"],
    chatReqs[1].headers["x-opencode-session"],
  );
});

test("preload.js IPC whitelists match main.js handlers and renderer calls", () => {
  const mainSrc = fs.readFileSync(
    path.join(__dirname, "../app/main.js"),
    "utf8",
  );
  const preloadSrc = fs.readFileSync(
    path.join(__dirname, "../app/preload.js"),
    "utf8",
  );

  const mainHandles = new Set(
    [...mainSrc.matchAll(/ipcMain\.handle\(\s*"([^"]+)"/g)].map((m) => m[1]),
  );
  const mainOns = new Set(
    [...mainSrc.matchAll(/ipcMain\.on\(\s*"([^"]+)"/g)].map((m) => m[1]),
  );

  const invokeBlock =
    /invoke:\s*\([^)]*\)\s*=>\s*\{\s*if\s*\(\s*\[([\s\S]*?)\]/.exec(preloadSrc);
  assert.ok(invokeBlock, "invoke whitelist block must exist in preload.js");
  const preloadInvokes = new Set(
    [...invokeBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]),
  );

  const sendBlock =
    /send:\s*\([^)]*\)\s*=>\s*\{\s*if\s*\(\s*\[([\s\S]*?)\]/.exec(preloadSrc);
  assert.ok(sendBlock, "send whitelist block must exist in preload.js");
  const preloadSends = new Set(
    [...sendBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]),
  );

  assert.deepEqual([...preloadInvokes].sort(), [...mainHandles].sort());
  assert.deepEqual([...preloadSends].sort(), [...mainOns].sort());

  // Also ensure every sky.invoke(...) and sky.send(...) in renderer scripts is whitelisted
  for (const file of ["bar.js", "setup.js", "overlay.js"]) {
    const src = fs.readFileSync(path.join(__dirname, "../app", file), "utf8");
    for (const m of src.matchAll(/sky\.invoke\(\s*"([^"]+)"/g)) {
      assert.ok(
        preloadInvokes.has(m[1]),
        `${file}: sky.invoke("${m[1]}") missing from preload.js`,
      );
    }
    for (const m of src.matchAll(/sky\.send\(\s*"([^"]+)"/g)) {
      assert.ok(
        preloadSends.has(m[1]),
        `${file}: sky.send("${m[1]}") missing from preload.js`,
      );
    }
  }
});
