const assert = require("node:assert/strict");
const test = require("node:test");

const {
  OpenCodeGo,
  OPENCODE_GO_BASE_URL,
  OPENCODE_GO_MODELS_URL,
  OPENCODE_GO_FALLBACK_MODEL,
  OPENCODE_GO_AUDIO_MODEL,
  DEFAULT_OPENCODE_PRESET,
  OPENCODE_GO_PRESETS,
  DEFAULT_OPENCODE_GO_MODELS,
  resolveOpenCodePreset,
  opencodeGoModelsFilter,
  fetchOpenCodeGoModels,
} = require("../app/opencode");
const { version: APP_VERSION } = require("../package.json");

function makeCallbacks(overrides = {}) {
  return {
    model: "deepseek-v4.1-flash",
    taskModel: "deepseek-v4.1-flash",
    chatModel: "mimo-v2.6-flash",
    preferences: "",
    language: "zh-Hans",
    magpieProvidersFile: "/nonexistent/magpie-providers.json",
    voiceEnv: {},
    arm() {},
    cancel() {},
    status() {},
    trace() {},
    frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
    act: async () => "Executed",
    done() {},
    error() {},
    ...overrides,
  };
}

test("resolveOpenCodePreset returns matching preset or defaults to balanced", () => {
  assert.equal(OPENCODE_GO_PRESETS.length, 5);
  const balanced = resolveOpenCodePreset(DEFAULT_OPENCODE_PRESET);
  assert.equal(balanced.id, "balanced");
  assert.equal(balanced.taskModel, "deepseek-v4.1-flash");
  assert.equal(balanced.chatModel, "mimo-v2.6-flash");

  const flagship = resolveOpenCodePreset("flagship");
  assert.equal(flagship.taskModel, "kimi-k3.1-pro");
  assert.equal(flagship.chatModel, "mimo-v2.6-flash");

  const fallback = resolveOpenCodePreset("nonexistent-preset");
  assert.equal(fallback.id, "balanced");
});

test("opencodeGoModelsFilter filters, labels, and ranks OpenCode Go models", async () => {
  const filtered = opencodeGoModelsFilter([
    {
      id: "zeta-vision",
      name: "Zeta Vision",
      type: "chat",
      modalities: { input: ["text", "image/png"] },
      capabilities: { tools: { supported: true } },
      go: { monthly_usage: { go: 80 }, featured: false },
    },
    {
      id: "mimo-v2.6-flash",
      name: "MiMo-V2.6-Flash",
      type: "chat",
      modalities: { input: ["text/plain", "image/jpeg", "audio/wav"] },
      capabilities: { tools: { supported: true } },
      go: { monthly_usage: { go: 60 }, featured: true },
    },
    {
      id: "deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash",
      type: "chat",
      modalities: { input: ["text/plain", "image/jpeg"] },
      capabilities: { tools: { supported: true } },
      go: { monthly_usage: { go: 100 }, featured: true },
    },
    {
      id: "deprecated-vision",
      type: "chat",
      status: "deprecated",
      modalities: { input: ["image/jpeg"] },
      capabilities: { tools: { supported: true } },
    },
    {
      id: "text-only",
      type: "chat",
      modalities: { input: ["text/plain"] },
      capabilities: { tools: { supported: true } },
    },
    {
      id: "embed-v1",
      type: "embedding",
      modalities: { input: ["image/jpeg"] },
      capabilities: { tools: { supported: true } },
    },
  ]);

  assert.deepEqual(
    filtered.map((m) => m.id),
    ["deepseek-v4.1-flash", "mimo-v2.6-flash", "zeta-vision"],
  );
  assert.equal(filtered[0].label, "deepseek-v4.1-flash · $100/月 · 推荐");
  assert.equal(filtered[0].audio, false);
  assert.equal(filtered[1].label, "mimo-v2.6-flash · $60/月 · 推荐");
  assert.equal(filtered[1].audio, true);
  assert.equal(filtered[2].label, "zeta-vision · $80/月");

  const seen = [];
  const fallbackList = await fetchOpenCodeGoModels(async (url, init) => {
    seen.push({ url, headers: init.headers });
    return new Response(JSON.stringify({ data: [] }), { status: 200 });
  });
  assert.equal(seen[0].url, OPENCODE_GO_MODELS_URL);
  assert.equal(seen[0].headers["User-Agent"], "Ruyi/" + APP_VERSION);
  assert.equal(fallbackList.length, DEFAULT_OPENCODE_GO_MODELS.length);
  assert.equal(fallbackList[0].id, "deepseek-v4.1-flash");
});

test("OpenCodeGo sends consistent headers and splits chatModel vs taskModel", async () => {
  const requests = [];
  const answers = [];
  const responses = [
    {
      choices: [{ message: { role: "assistant", content: "你好，我在。" } }],
    },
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
                    steps: [{ action: "click", x: 500, y: 500 }],
                  }),
                },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [{ message: { role: "assistant", content: "已点击。" } }],
    },
  ];

  const client = new OpenCodeGo(
    "oc-test-key",
    makeCallbacks({
      done: (msg) => answers.push(msg),
    }),
    async (url, init) => {
      requests.push({
        url,
        headers: init.headers,
        body: JSON.parse(init.body),
      });
      return new Response(JSON.stringify(responses.shift()), { status: 200 });
    },
  );

  await client.ask("你好呀");
  await client.ask("帮我点击屏幕中间");

  assert.equal(requests.length, 3);
  assert.equal(requests[0].url, OPENCODE_GO_BASE_URL + "/chat/completions");
  assert.equal(requests[0].body.model, "mimo-v2.6-flash");
  assert.equal(requests[1].body.model, "deepseek-v4.1-flash");
  assert.equal(requests[2].body.model, "deepseek-v4.1-flash");

  const session = requests[0].headers["x-opencode-session"];
  assert.match(session, /^ses_[0-9a-f]{32}$/);
  for (const req of requests) {
    assert.equal(req.headers["User-Agent"], "Ruyi/" + APP_VERSION);
    assert.equal(req.headers["x-opencode-session"], session);
    assert.equal(req.headers.Authorization, "Bearer oc-test-key");
  }
  assert.deepEqual(answers, ["你好，我在。", "已点击。"]);
});

test("OpenCodeGo auto-falls back from region-gated model to mimo-v2.6-flash and remembers it", async () => {
  const requests = [];
  const traces = [];
  const answers = [];

  const client = new OpenCodeGo(
    "oc-test-key",
    makeCallbacks({
      trace: (msg) => traces.push(msg),
      done: (msg) => answers.push(msg),
    }),
    async (url, init) => {
      const body = JSON.parse(init.body);
      requests.push({ url, model: body.model });
      if (body.model === "deepseek-v4.1-flash") {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Model deepseek-v4.1-flash is restricted in your region. Enable Global privacy setting.",
            },
          }),
          { status: 403 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            { message: { role: "assistant", content: "已完成点击。" } },
          ],
        }),
        { status: 200 },
      );
    },
  );

  await client.ask("帮我点击左上角按钮");
  assert.equal(client.regionFallbackActive, true);
  assert.deepEqual(
    requests.map((r) => r.model),
    ["deepseek-v4.1-flash", OPENCODE_GO_FALLBACK_MODEL],
  );
  assert.ok(
    traces.some((t) => t.includes("已自动切换至 MiMo-V2.6-Flash")),
    "expected region fallback trace message",
  );

  // Subsequent desktop task should go straight to fallback model without hitting deepseek-v4.1-flash again
  await client.ask("帮我点击右下角按钮");
  assert.deepEqual(
    requests.map((r) => r.model),
    [
      "deepseek-v4.1-flash",
      OPENCODE_GO_FALLBACK_MODEL,
      OPENCODE_GO_FALLBACK_MODEL,
    ],
  );
  assert.deepEqual(answers, ["已完成点击。", "已完成点击。"]);
});

test("OpenCodeGo surfaces clear entitlement error on 403 subscription required", async () => {
  const errors = [];
  const client = new OpenCodeGo(
    "oc-test-key",
    makeCallbacks({
      error: (msg) => errors.push(msg),
    }),
    async () =>
      new Response(
        JSON.stringify({
          error: {
            type: "EntitlementError",
            message: "OpenCode Go subscription required",
          },
        }),
        { status: 403 },
      ),
  );

  await client.ask("你好");
  assert.equal(errors.length, 1);
  assert.equal(
    errors[0],
    "OpenCode Go subscription required. Check your Go plan at opencode.ai/console.",
  );
});

test("OpenCodeGo falls back to native mimo-v2.6-flash audio transcription without Whisper or DeepSeek key", async () => {
  const audioReqs = [];
  const client = new OpenCodeGo(
    "oc-test-key",
    makeCallbacks({
      getDeepSeekKey: () => "",
    }),
    async (url, init) => {
      if (url.includes("127.0.0.1:8178")) {
        throw Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        });
      }
      audioReqs.push({
        url,
        headers: init.headers,
        body: JSON.parse(init.body),
      });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "打开浏览器。" } }],
        }),
        { status: 200 },
      );
    },
  );

  await client.voiceReady();
  const transcript = await client.transcribe("data:audio/wav;base64,UklGRg==");

  assert.equal(transcript, "打开浏览器");
  assert.equal(audioReqs.length, 1);
  assert.equal(audioReqs[0].url, OPENCODE_GO_BASE_URL + "/chat/completions");
  assert.equal(audioReqs[0].body.model, OPENCODE_GO_AUDIO_MODEL);
  assert.equal(audioReqs[0].headers["User-Agent"], "Ruyi/" + APP_VERSION);
  assert.match(
    audioReqs[0].headers["x-opencode-session"],
    /^ses_[0-9a-f]{32}$/,
  );
  const userContent = audioReqs[0].body.messages[1].content;
  const audioPart = userContent.find((p) => p.type === "input_audio");
  assert.deepEqual(audioPart, {
    type: "input_audio",
    input_audio: { format: "wav", data: "UklGRg==" },
  });
});

test("OpenCodeGo prefers DeepSeek ASR when available and falls back to OpenCode audio if DeepSeek key fails", async () => {
  const seen = [];
  const traces = [];
  const client = new OpenCodeGo(
    "oc-test-key",
    makeCallbacks({
      getDeepSeekKey: () => "sk-ds-expired",
      trace: (msg) => traces.push(msg),
    }),
    async (url) => {
      seen.push(url);
      if (url.includes("127.0.0.1:8178")) {
        throw Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        });
      }
      if (url.endsWith("/v1/tools/asr")) {
        return new Response(JSON.stringify({ error: "insufficient balance" }), {
          status: 402,
        });
      }
      if (url.startsWith(OPENCODE_GO_BASE_URL)) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: "打开微信。" } }],
          }),
          { status: 200 },
        );
      }
      throw Error("Unexpected URL: " + url);
    },
  );

  const first = await client.transcribe("data:audio/wav;base64,UklGRg==");
  assert.equal(first, "打开微信");
  assert.equal(client.deepseekAsrDisabled, true);
  assert.ok(traces.some((t) => t.includes("OpenCode Go 内置语音识别")));

  seen.length = 0;
  const second = await client.transcribe("data:audio/wav;base64,UklGRg==");
  assert.equal(second, "打开微信");
  assert.equal(
    seen.some((u) => u.endsWith("/v1/tools/asr")),
    false,
  );
});

test("OpenCodeGo filters 00:00 timestamp hallucinations from audio transcripts", async () => {
  const client = new OpenCodeGo(
    "oc-test-key",
    makeCallbacks({ getDeepSeekKey: () => "" }),
    async (url) => {
      if (url.includes("127.0.0.1:8178")) {
        throw Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "00:00" } }] }),
        { status: 200 },
      );
    },
  );

  const transcript = await client.transcribe("data:audio/wav;base64,UklGRg==");
  assert.equal(transcript, "");
});

test("handleDraftAudio surfaces ASR errors visibly instead of swallowing them", async () => {
  const traces = [];
  const activities = [];
  const client = new OpenCodeGo(
    "oc-test-key",
    makeCallbacks({
      getDeepSeekKey: () => "",
      trace: (msg) => traces.push(msg),
      activity: (msg) => activities.push(msg),
    }),
    async (url) => {
      if (url.includes("127.0.0.1:8178")) {
        throw Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        });
      }
      return new Response(JSON.stringify({ error: { message: "bad key" } }), {
        status: 401,
      });
    },
  );

  await client.handleDraftAudio("data:audio/wav;base64,UklGRg==");
  assert.match(client.lastAsrError, /OpenCode Go API key/);
  assert.ok(traces.some((t) => t.includes("语音识别失败")));
  assert.ok(activities.some((a) => a.includes("语音识别失败")));
});
