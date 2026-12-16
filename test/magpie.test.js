const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  Magpie,
  fetchMagpieModels,
  readMagpieDeepSeekKey,
  resolveMagpieVoiceKey,
} = require("../app/magpie");
const { saveConfig } = require("../app/providers");

function tempProvidersFile(payload) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ruyi-magpie-test-"));
  const file = path.join(dir, "providers.json");
  if (payload !== undefined) {
    fs.writeFileSync(
      file,
      typeof payload === "string" ? payload : JSON.stringify(payload),
    );
  }
  return { dir, file };
}

test("resolveMagpieVoiceKey prioritizes Ruyi key, env DEEPSEEK_API_KEY, then magpie providers.json", () => {
  const { dir, file } = tempProvidersFile({
    providers: [
      { id: "openai", key: "sk-other" },
      { id: "deepseek", key: "sk-from-magpie-file" },
    ],
  });

  try {
    assert.equal(readMagpieDeepSeekKey(file), "sk-from-magpie-file");
    assert.equal(
      resolveMagpieVoiceKey({
        ruyiDeepSeekKey: "sk-ruyi",
        providersFile: file,
        env: { DEEPSEEK_API_KEY: "sk-env" },
      }),
      "sk-ruyi",
    );
    assert.equal(
      resolveMagpieVoiceKey({
        ruyiDeepSeekKey: "",
        providersFile: file,
        env: { DEEPSEEK_API_KEY: "sk-env" },
      }),
      "sk-env",
    );
    assert.equal(
      resolveMagpieVoiceKey({
        ruyiDeepSeekKey: "",
        providersFile: file,
        env: {},
      }),
      "sk-from-magpie-file",
    );
    assert.equal(
      resolveMagpieVoiceKey({
        ruyiDeepSeekKey: "",
        providersFile: path.join(dir, "missing.json"),
        env: {},
      }),
      "",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("fetchMagpieModels filters image+tool models and gives clear error when Magpie is down", async () => {
  const models = await fetchMagpieModels(
    "http://127.0.0.1:3425/v1",
    async (url) => {
      assert.equal(url, "http://127.0.0.1:3425/v1/models");
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "cursor/gemini-4-hydrogen@300k",
              architecture: { input_modalities: ["text", "image"] },
              supported_parameters: ["tools"],
            },
            {
              id: "text-only",
              architecture: { input_modalities: ["text"] },
              supported_parameters: ["tools"],
            },
          ],
        }),
        { status: 200 },
      );
    },
  );
  assert.deepEqual(
    models.map((m) => m.id),
    ["cursor/gemini-4-hydrogen@300k"],
  );

  await assert.rejects(
    () =>
      fetchMagpieModels("http://127.0.0.1:3425/v1", async () => {
        const err = new Error("fetch failed");
        err.cause = { code: "ECONNREFUSED" };
        throw err;
      }),
    /Magpie gateway is not running at http:\/\/127\.0\.0\.1:3425\/v1/,
  );
});

test("Magpie uses gateway for vision+tools and DeepSeek ASR/TTS from magpie providers.json", async () => {
  const { dir, file } = tempProvidersFile({
    providers: [{ id: "deepseek", key: "sk-magpie-ds-key" }],
  });
  const seen = [];
  const played = [];
  const actions = [];
  const answers = [];

  try {
    const client = new Magpie(
      "",
      {
        model: "cursor/gemini-4-hydrogen@300k",
        magpieUrl: "http://127.0.0.1:3425/v1",
        magpieProvidersFile: file,
        getDeepSeekKey: () => "",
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
        play: (audio) => played.push(audio),
        done: (msg) => answers.push(msg),
        error: (msg) => assert.fail("Unexpected error: " + msg),
      },
      async (url, init) => {
        seen.push({ url, headers: init.headers });
        if (url === "https://api.deepseek.com/v1/tools/asr") {
          return new Response(JSON.stringify({ text: "打开浏览器。" }), {
            status: 200,
          });
        }
        if (url === "https://api.deepseek.com/v1/tools/tts") {
          return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
        }
        if (url === "http://127.0.0.1:3425/v1/chat/completions") {
          if (seen.filter((s) => s.url === url).length === 1) {
            return new Response(
              JSON.stringify({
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
                              steps: [{ action: "click", x: 500, y: 500 }],
                            }),
                          },
                        },
                      ],
                    },
                  },
                ],
              }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              choices: [
                { message: { role: "assistant", content: "已打开。" } },
              ],
            }),
            { status: 200 },
          );
        }
        throw Error("Unexpected URL: " + url);
      },
    );

    await client.voiceReady();
    const transcript = await client.transcribe(
      "data:audio/wav;base64,UklGRg==",
      new AbortController().signal,
    );
    assert.equal(transcript, "打开浏览器");
    assert.equal(seen[0].headers.Authorization, "Bearer sk-magpie-ds-key");

    await client.ask("帮我点中间");
    assert.deepEqual(actions, [[{ action: "click", x: 500, y: 500 }]]);
    assert.deepEqual(answers, ["已打开。"]);
    assert.equal(seen[1].url, "http://127.0.0.1:3425/v1/chat/completions");
    assert.equal(seen[1].headers.Authorization, undefined);

    await client.synthesize("已打开。", new AbortController().signal);
    assert.equal(played.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("saveConfig persists magpie provider without requiring an API key", () => {
  const saved = saveConfig(
    {},
    {
      provider: "magpie",
      model: "cursor/gemini-4-hydrogen@300k",
      magpieUrl: "http://127.0.0.1:3425/v1/",
      preferences: "",
      language: "zh-Hans",
    },
    { isEncryptionAvailable: () => false },
    {},
  );
  assert.equal(saved.provider, "magpie");
  assert.equal(saved.magpieUrl, "http://127.0.0.1:3425/v1");
  assert.equal(saved.models.magpie, "cursor/gemini-4-hydrogen@300k");
});

test("Magpie classifies busy follow-up speech via gateway and queues new commands", async () => {
  const { dir, file } = tempProvidersFile({
    providers: [{ id: "deepseek", key: "sk-magpie-ds-key" }],
  });
  const seen = [];
  const traces = [];

  try {
    const client = new Magpie(
      "",
      {
        model: "cursor/gemini-4-hydrogen@300k",
        magpieUrl: "http://127.0.0.1:3425/v1",
        magpieProvidersFile: file,
        getDeepSeekKey: () => "",
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel() {},
        status() {},
        trace: (t) => traces.push(t),
        frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
        act: async () => "Executed",
        done() {},
        error() {},
      },
      async (url, init) => {
        seen.push({
          url,
          headers: init.headers,
          body: init.body instanceof FormData ? null : JSON.parse(init.body),
        });
        if (url === "https://api.deepseek.com/v1/tools/asr") {
          return new Response(
            JSON.stringify({ text: "啊，帮我总结前10条消息" }),
            { status: 200 },
          );
        }
        if (url === "http://127.0.0.1:3425/v1/chat/completions") {
          return new Response(
            JSON.stringify({
              choices: [{ message: { role: "assistant", content: "QUEUE" } }],
            }),
            { status: 200 },
          );
        }
        throw Error("Unexpected URL: " + url);
      },
    );

    client.running = true;
    client.currentGoal = "在 Chrome 里打开 Twitter";
    await client.handleBusyAudio("data:audio/wav;base64,UklGRg==");

    assert.deepEqual(client.taskQueue, ["啊，帮我总结前10条消息"]);
    assert.ok(
      traces.some((t) => t.includes("已加入排队（第 1 项）")),
      "should queue the follow-up command",
    );
    const classifyReq = seen.find(
      (s) => s.url === "http://127.0.0.1:3425/v1/chat/completions",
    );
    assert.ok(classifyReq);
    assert.equal(classifyReq.headers.Authorization, undefined);
    assert.equal(classifyReq.body.model, "cursor/gemini-4-hydrogen@300k");
    assert.equal(classifyReq.body.thinking, undefined);

    assert.equal(
      await client.classifyBusySpeech(
        "停下动作",
        "在 Chrome 里打开 Twitter",
        new AbortController().signal,
      ),
      "STOP",
    );
    assert.equal(
      await client.classifyBusySpeech(
        "然后往下滚动",
        "在 Chrome 里打开 Twitter",
        new AbortController().signal,
      ),
      "MERGE",
    );
    assert.equal(
      await client.classifyBusySpeech(
        "嗯",
        "在 Chrome 里打开 Twitter",
        new AbortController().signal,
      ),
      "IGNORE",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
