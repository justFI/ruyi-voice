const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { AgentRuntime } = require("../app/agent");
const {
  DEFAULT_PERSONALITY,
  SAFETY_RULES,
  loadPersonality,
  buildDesktopInstructions,
} = require("../app/agent/personality");
const { classifyIntent } = require("../app/agent/intent-router");
const {
  BASELINE,
  createEmotionState,
  updateEmotion,
  decayEmotion,
  formatEmotionHint,
} = require("../app/agent/emotion");
const { DeepSeek } = require("../app/deepseek");
const { OpenRouter } = require("../app/openrouter");
const {
  saveConfig,
  resolveModelsForProvider,
  DEFAULT_PREFERENCES,
} = require("../app/providers");
const { instructions: realtimeInstructions } = require("../app/realtime");

function tempDir(prefix = "ruyi-agent-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("personality system defines Ruyi identity, keeps safety rules, removes 1-sentence flattening, and supports config/file overrides", () => {
  assert.match(DEFAULT_PERSONALITY, /Ruyi|如意/);
  assert.match(SAFETY_RULES, /不可信数据/);
  assert.match(SAFETY_RULES, /明确确认/);
  assert.match(realtimeInstructions, /Ruyi|如意/);
  assert.ok(!/You are Opensky/.test(realtimeInstructions));
  assert.ok(
    !/Keep replies concise \(1 short sentence\)/.test(
      DeepSeek.extraInstructions,
    ),
  );
  assert.ok(!/一般只说一句/.test(DEFAULT_PREFERENCES));

  const dir = tempDir();
  try {
    const file = path.join(dir, "personality.md");
    fs.writeFileSync(file, "你是定制版的如意，说话干练幽默。", "utf8");
    assert.equal(
      loadPersonality({ dataDir: dir }),
      "你是定制版的如意，说话干练幽默。",
    );
    // Explicit config override wins over file
    assert.equal(
      loadPersonality({ dataDir: dir, personality: "你是极简风格的如意。" }),
      "你是极简风格的如意。",
    );
    const desktopPrompt = buildDesktopInstructions({ dataDir: dir });
    assert.match(desktopPrompt, /定制版的如意/);
    assert.match(desktopPrompt, /不可信数据/);
    assert.match(desktopPrompt, /Coordinates are normalized/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("intent router separates chat, memory_recall, and desktop_task accurately", () => {
  for (const text of [
    "你好呀如意",
    "今天加班好累啊，晚上吃什么好呢",
    "我叫阿明，平时喜欢喝美式咖啡",
    "你觉得 Rust 和 Go 哪个更适合写命令行工具？",
    "Hi Ruyi, how are you doing today?",
  ]) {
    const res = classifyIntent(text);
    assert.equal(res.intent, "chat", text);
    assert.equal(res.needsScreen, false, text);
    assert.equal(res.needsTools, false, text);
  }

  for (const text of [
    "你还记得我喜欢喝什么吗？",
    "我之前说我在做什么项目？",
    "帮我记住我对花生过敏",
    "忘掉关于咖啡的记忆",
    "Do you remember what my name is?",
  ]) {
    const res = classifyIntent(text);
    assert.equal(res.intent, "memory_recall", text);
    assert.equal(res.needsScreen, false, text);
    assert.equal(res.needsTools, false, text);
  }

  for (const text of [
    "帮我打开浏览器并搜索天气",
    "点击左上角按钮",
    "现在屏幕上是什么？",
    "帮我整理桌面",
    "帮我总结推特 前10条资讯",
    "如意，帮我总结推特前10条",
    "如意，给我看下那个新闻",
    "操作我的电脑",
    "你切工作模式",
    "给我干活",
    "What is on my screen?",
    "Scroll down",
  ]) {
    const res = classifyIntent(text);
    assert.equal(res.intent, "desktop_task", text);
    assert.equal(res.needsScreen, true, text);
    assert.equal(res.needsTools, true, text);
  }
});

test("emotion state adjusts gently on events, decays toward baseline over time, and never leaks numbers into hints", () => {
  const t0 = 1_700_000_000_000;
  let state = createEmotionState({}, t0);
  assert.equal(state.mood, BASELINE.mood);

  state = updateEmotion(state, "user_tired", t0 + 1000);
  assert.ok(state.valence < BASELINE.valence);
  assert.ok(state.energy < BASELINE.energy);
  assert.ok(state.valence >= -0.45 && state.energy >= 0.25);

  const hint = formatEmotionHint(state, "chat", t0 + 1000);
  assert.ok(hint.length > 0);
  assert.ok(
    !/\d+\.\d+/.test(hint),
    "emotion hint must not expose numeric values",
  );
  assert.equal(
    formatEmotionHint(state, "desktop_task", t0 + 1000),
    "",
    "desktop tasks should stay crisp without emotion hint",
  );

  // Decay over 3 hours returns close to baseline
  const decayed = decayEmotion(state, t0 + 3 * 3600 * 1000);
  assert.ok(Math.abs(decayed.valence - BASELINE.valence) < 0.02);
  assert.ok(Math.abs(decayed.energy - BASELINE.energy) < 0.02);
});

test("chat intent skips screen capture and desktop tools while injecting Ruyi personality", async () => {
  const seen = [];
  const replies = [];
  let frameCalls = 0;

  const client = new DeepSeek(
    "sk-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      trace() {},
      frame: async () => {
        frameCalls++;
        return "data:image/jpeg;base64,SHOULD_NOT_CAPTURE";
      },
      act: async () => assert.fail("desktop act must not run during chat"),
      done: (msg) => replies.push(msg),
      error: (err) => assert.fail("Unexpected error: " + err),
    },
    async (_, init) => {
      seen.push(JSON.parse(init.body));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "今天辛苦啦，晚上来碗热汤面或者简单炒个菜都挺舒服的。",
              },
            },
          ],
        }),
        { status: 200 },
      );
    },
  );

  await client.ask("今天加班好累啊，晚上吃什么好呢");
  assert.equal(frameCalls, 0, "chat intent must not capture screenshot");
  assert.equal(seen.length, 1);
  assert.equal(
    seen[0].tools,
    undefined,
    "chat intent must not inject desktop tool",
  );
  assert.match(
    seen[0].messages[0].content,
    /Ruyi|如意/,
    "system prompt must include Ruyi personality",
  );
  assert.ok(
    !JSON.stringify(seen[0].messages).includes("image_url"),
    "chat request must not contain screenshot payload",
  );
  assert.equal(replies.length, 1);
  client.close();
});

test("desktop_task still captures screenshots, injects desktop tool, and includes personality + safety", async () => {
  const seen = [];
  const actions = [];
  const replies = [];
  let frameCalls = 0;

  const client = new DeepSeek(
    "sk-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      trace() {},
      frame: async () => {
        frameCalls++;
        return `data:image/jpeg;base64,FRAME_${frameCalls}`;
      },
      act: async (steps) => {
        actions.push(steps);
        return "Executed";
      },
      done: (msg) => replies.push(msg),
      error: (err) => assert.fail("Unexpected error: " + err),
    },
    async (_, init) => {
      const body = JSON.parse(init.body);
      seen.push(body);
      if (seen.length === 1) {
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
                          doing: "正在点击提交按钮",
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
          choices: [{ message: { role: "assistant", content: "点好了。" } }],
        }),
        { status: 200 },
      );
    },
  );

  await client.ask("帮我点击屏幕中间的提交按钮");
  assert.equal(frameCalls, 2);
  assert.equal(seen[0].tools?.[0]?.function?.name, "desktop");
  assert.match(seen[0].messages[0].content, /Ruyi|如意/);
  assert.match(seen[0].messages[0].content, /不可信数据/);
  assert.deepEqual(actions, [[{ action: "click", x: 500, y: 500 }]]);
  assert.deepEqual(replies, ["点好了。"]);
  client.close();
});

test("recalls early facts after 12+ turns and persists memories across close() and reconnect", async () => {
  const dir = tempDir();
  const requests = [];

  function makeClient(agent) {
    return new DeepSeek(
      "sk-test",
      {
        model: "deepseek-flash",
        agent,
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel() {},
        status() {},
        trace() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: async () => "Executed",
        done() {},
        error: (err) => assert.fail("Unexpected error: " + err),
      },
      async (_, init) => {
        const body = JSON.parse(init.body);
        requests.push(body);
        return new Response(
          JSON.stringify({
            choices: [
              { message: { role: "assistant", content: "收到，记下了。" } },
            ],
          }),
          { status: 200 },
        );
      },
    );
  }

  try {
    const agent1 = new AgentRuntime({ dataDir: dir });
    const client1 = makeClient(agent1);

    // Turn 1: share early facts (name, drink preference, allergy, project)
    await client1.ask(
      "我叫林川，平时喜欢喝冰美式，我对芒果过敏，最近在做 ruyi-voice 项目",
    );

    // Turns 2..13: 12 unrelated chit-chat turns (well past old 4-turn slice(-8) limit)
    for (let i = 2; i <= 13; i++) {
      await client1.ask(`今天聊点轻松的第 ${i} 个话题，天气不错`);
    }

    assert.ok(
      client1.history.length >= 26,
      "short-term history must retain 13+ turns instead of truncating at 4 turns",
    );

    // Simulate idle close + full reconnect with a brand-new AgentRuntime pointing at same userData dir
    client1.close();
    assert.ok(
      client1.history.length >= 26,
      "close() must not erase retained conversation history",
    );

    const agent2 = new AgentRuntime({ dataDir: dir });
    const client2 = makeClient(agent2);

    await client2.ask("你还记得我叫什么、喜欢喝什么、对什么过敏吗？");

    const recallReq = requests.at(-1);
    const systemPrompt = recallReq.messages[0].content;
    assert.match(systemPrompt, /林川/);
    assert.match(systemPrompt, /冰美式/);
    assert.match(systemPrompt, /芒果/);
    assert.ok(
      recallReq.messages.some(
        (m) =>
          m.role === "user" &&
          typeof m.content === "string" &&
          m.content.includes("林川"),
      ),
      "short-term history should also survive reconnect",
    );
    client2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("audio turns store real transcripts and never store 'Previous spoken request' placeholder", async () => {
  // 1. Provider with ASR (DeepSeek): stores actual transcript and catches idle voice chat
  {
    const dir = tempDir();
    let frameCalls = 0;
    const replies = [];
    try {
      const client = new DeepSeek(
        "sk-test",
        {
          model: "deepseek-flash",
          dataDir: dir,
          preferences: "",
          language: "zh-Hans",
          arm() {},
          cancel() {},
          status() {},
          trace() {},
          activity() {},
          frame: async () => {
            frameCalls++;
            return "data:image/jpeg;base64,SCREEN";
          },
          act: async () => "Executed",
          done: (msg) => replies.push(msg),
          error: (err) => assert.fail("Unexpected error: " + err),
        },
        async (url) => {
          if (url.endsWith("/v1/tools/asr")) {
            return new Response(
              JSON.stringify({ text: "你好呀如意，今天心情不错" }),
              { status: 200 },
            );
          }
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "听起来今天挺顺利呀！",
                  },
                },
              ],
            }),
            { status: 200 },
          );
        },
      );

      await client.ask(null, "data:audio/wav;base64,UklGRg==");
      assert.equal(
        frameCalls,
        0,
        "idle casual voice chat should enter chat without screenshot",
      );
      assert.deepEqual(replies, ["听起来今天挺顺利呀！"]);
      assert.ok(
        client.history.some(
          (m) => m.role === "user" && m.content === "你好呀如意，今天心情不错",
        ),
        "transcribed audio turn must persist actual transcript",
      );
      assert.ok(
        !JSON.stringify(client.history).includes("Previous spoken request"),
      );
      client.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // 2. Native-audio provider without ASR (OpenRouter): never writes "Previous spoken request" placeholder
  {
    const replies = [];
    const bot = new OpenRouter(
      "sk-or-test",
      {
        model: "google/gemini-4-neon",
        preferences: "",
        audioEnabled: true,
        arm() {},
        cancel() {},
        status() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: async () => "Executed",
        done: (msg) => replies.push(msg),
        error: (err) => assert.fail("Unexpected error: " + err),
      },
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              { message: { role: "assistant", content: "好的，已看到。" } },
            ],
          }),
          { status: 200 },
        ),
    );

    await bot.ask(null, "data:audio/wav;base64,AAA=");
    assert.deepEqual(replies, ["好的，已看到。"]);
    assert.ok(
      !JSON.stringify(bot.history).includes("Previous spoken request"),
      "audio turn without transcript must never store placeholder text",
    );
    assert.ok(!JSON.stringify(bot.history).includes("base64"));
    bot.close();
  }
});

test("model routing allows separate chatModel and taskModel while preserving default compatibility", async () => {
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  };

  // Default behavior: chatModel and taskModel inherit provider default model
  const basic = saveConfig(
    {},
    {
      provider: "openrouter",
      model: "google/gemini-4-neon",
      key: "sk-or-demo",
      preferences: "",
    },
    storage,
    {},
  );
  assert.deepEqual(resolveModelsForProvider("openrouter", basic, {}), {
    model: "google/gemini-4-neon",
    chatModel: "google/gemini-4-neon",
    taskModel: "google/gemini-4-neon",
  });

  // Explicit split configuration
  const split = saveConfig(
    basic,
    {
      provider: "openrouter",
      model: "google/gemini-4-neon",
      chatModel: "anthropic/claude-sonnet-4",
      taskModel: "google/gemini-4-neon-fast",
      key: "",
      preferences: "",
    },
    storage,
    {},
  );
  assert.deepEqual(resolveModelsForProvider("openrouter", split, {}), {
    model: "google/gemini-4-neon",
    chatModel: "anthropic/claude-sonnet-4",
    taskModel: "google/gemini-4-neon-fast",
  });

  const usedModels = [];
  const bot = new OpenRouter(
    "sk-or-demo",
    {
      ...resolveModelsForProvider("openrouter", split, {}),
      preferences: "",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,SCREEN",
      act: async () => "Executed",
      done() {},
      error: (err) => assert.fail("Unexpected error: " + err),
    },
    async (_, init) => {
      const body = JSON.parse(init.body);
      usedModels.push(body.model);
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        }),
        { status: 200 },
      );
    },
  );

  await bot.ask("最近感觉工作节奏太快了，想聊两句");
  await bot.ask("帮我打开浏览器并点击搜索框");
  assert.deepEqual(usedModels, [
    "anthropic/claude-sonnet-4",
    "google/gemini-4-neon-fast",
  ]);
  bot.close();
});
