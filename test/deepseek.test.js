const test = require("node:test");
const assert = require("node:assert/strict");
const { DeepSeek } = require("../app/deepseek");
const {
  saveConfig,
  readKey,
  availableKey,
  credentials,
  modelSettings,
} = require("../app/providers");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from(s),
  decryptString: (b) => b.toString(),
};

test("DeepSeek saves and removes only its own credential and rejects mismatched keys", () => {
  const saved = saveConfig(
    {},
    {
      provider: "deepseek",
      model: "deepseek-flash",
      key: "sk-deepseek-test",
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(saved.provider, "deepseek");
  assert.equal(modelSettings(saved).deepseek, "deepseek-flash");
  assert.equal(readKey("deepseek", saved, storage, {}), "sk-deepseek-test");
  assert.equal(
    readKey("deepseek", saved, storage, { DEEPSEEK_API_KEY: "sk-env-key" }),
    "sk-env-key",
  );
  assert.equal(
    availableKey({}, { DEEPSEEK_API_KEY: "sk-env-key" }),
    "deepseek",
  );
  assert.equal(credentials(saved, {}).deepseek.saved, true);
  assert(!JSON.stringify(credentials(saved, {})).includes("sk-deepseek-test"));

  for (const [key, pattern] of [
    ["sk-or-wrong", /OpenRouter/],
    ["AIzaWrong", /Gemini/],
    ["vck_wrong", /Vercel/],
    ["", /DeepSeek/],
  ]) {
    assert.throws(
      () =>
        saveConfig(
          {},
          {
            provider: "deepseek",
            model: "deepseek-flash",
            key,
            preferences: "",
          },
          storage,
          {},
        ),
      pattern,
    );
  }

  const removed = saveConfig(
    saved,
    {
      provider: "deepseek",
      model: "deepseek-flash",
      key: "",
      remove: true,
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(readKey("deepseek", removed, storage, {}), "");
});

test("DeepSeek sends screenshots and executes desktop tool calls against the official endpoint", async () => {
  const seen = [];
  const actions = [];
  const replies = [];
  let frameCount = 0;
  const responses = [
    {
      choices: [
        {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_ds_1",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify({
                    steps: [{ action: "click", x: 500, y: 400 }],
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
          message: {
            role: "assistant",
            content: "已点击目标按钮。",
          },
        },
      ],
    },
  ];

  const client = new DeepSeek(
    "sk-deepseek-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => `data:image/jpeg;base64,FRAME${++frameCount}`,
      act: async (steps) => {
        actions.push(steps);
        return "Clicked";
      },
      done: (text) => replies.push(text),
      error: (err) => assert.fail(err),
    },
    async (url, init) => {
      seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => responses.shift(),
      };
    },
  );

  await client.ask("帮我点一下中间按钮");
  assert.equal(seen.length, 2);
  assert.equal(seen[0].url, "https://api.deepseek.com/chat/completions");
  assert.equal(seen[0].headers.Authorization, "Bearer sk-deepseek-test");
  assert.equal(seen[0].body.model, "deepseek-flash");
  assert.deepEqual(actions, [[{ action: "click", x: 500, y: 400 }]]);
  assert.deepEqual(replies, ["已点击目标按钮。"]);
  assert.equal(frameCount, 2);
});

test("DeepSeek voice uses official ASR and TTS without local Whisper", async () => {
  const calls = [];
  const played = [];
  const replies = [];
  const wavBytes = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
  const client = new DeepSeek(
    "sk-deepseek-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "auto",
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,SCREEN1",
      act: async () => "Executed",
      done: (text) => replies.push(text),
      play: (audio) => played.push(audio),
      error: (err) => assert.fail(err),
    },
    async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/v1/tools/asr")) {
        assert.equal(init.headers.Authorization, "Bearer sk-deepseek-test");
        assert.ok(init.body instanceof FormData);
        assert.ok(init.body.get("file"));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            request_id: "req_1",
            text: "现在屏幕上是什么？",
            duration_ms: 1800,
          }),
        };
      }
      if (url.endsWith("/chat/completions")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: { role: "assistant", content: "当前是桌面设置页面。" },
              },
            ],
          }),
        };
      }
      if (url.endsWith("/v1/tools/tts")) {
        const body = JSON.parse(init.body);
        assert.equal(body.text, "当前是桌面设置页面。");
        assert.equal(body.voice_id, "stella");
        assert.equal(body.format, "wav");
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => wavBytes.buffer,
        };
      }
      throw Error("Unexpected URL: " + url);
    },
  );

  await client.voiceReady();
  await client.ask(null, "data:audio/wav;base64,UklGRg==");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(
    calls.map((c) => c.url),
    [
      "https://api.deepseek.com/v1/tools/asr",
      "https://api.deepseek.com/chat/completions",
      "https://api.deepseek.com/v1/tools/tts",
    ],
  );
  assert.deepEqual(replies, ["当前是桌面设置页面。"]);
  assert.equal(played.length, 1);
  assert.deepEqual(played[0], wavBytes);
});

test("DeepSeek normalizes step aliases and retries once on invalid tool arguments", async () => {
  const actions = [];
  const replies = [];
  const traces = [];
  const responses = [
    {
      choices: [
        {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "bad_1",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify({
                    steps: [{ action: "press" }],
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
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "ok_2",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify({
                    steps: [
                      { action: "open", app: "WeChat" },
                      { action: "press", key: "Cmd+C" },
                    ],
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
          message: {
            role: "assistant",
            content: "已打开微信并复制。",
          },
        },
      ],
    },
  ];

  const client = new DeepSeek(
    "sk-deepseek-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      trace: (line) => traces.push(line),
      frame: async () => "data:image/jpeg;base64,SCREEN",
      act: async (steps) => {
        actions.push(steps);
        return "Executed";
      },
      done: (text) => replies.push(text),
      error: (err) => assert.fail(err),
    },
    async () => ({
      ok: true,
      status: 200,
      json: async () => responses.shift(),
    }),
  );

  await client.ask("打开微信然后复制");
  assert.deepEqual(actions, [
    [
      { action: "open", app: "WeChat", text: "wechat" },
      { action: "press", key: "Cmd+C", text: "primary+c" },
    ],
  ]);
  assert.deepEqual(replies, ["已打开微信并复制。"]);
  assert.ok(traces.some((t) => t.includes("参数修正重试")));
});

test("DeepSeek keeps running on ambient speech, stops on '停下动作', and switches on modifying command", async () => {
  const quiet = Buffer.alloc(640);
  const loud = Buffer.alloc(640, 20);
  const feedVoice = (bot) => {
    for (let i = 0; i < 6; i++) bot.audio(loud);
    for (let i = 0; i < 34; i++) bot.audio(quiet);
  };

  // 1. Ambient / unrelated speech while busy must NOT interrupt the running task.
  {
    let releaseStep;
    let cancels = 0;
    const replies = [];
    const traces = [];
    let chatTurn = 0;
    const bot = new DeepSeek(
      "sk-deepseek-test",
      {
        model: "deepseek-flash",
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel: () => cancels++,
        status() {},
        trace: (line) => traces.push(line),
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: () =>
          new Promise((resolve) => {
            releaseStep = () => resolve("Clicked");
          }),
        done: (text) => replies.push(text),
        error: (err) => assert.fail(err),
      },
      async (url, init) => {
        if (url.endsWith("/v1/tools/asr"))
          return {
            ok: true,
            status: 200,
            json: async () => ({ text: "今晚吃什么呀" }),
          };
        const body = JSON.parse(init.body);
        if (body.max_tokens === 16)
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [{ message: { content: "IGNORE" } }],
            }),
          };
        chatTurn++;
        if (chatTurn === 1)
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "c1",
                        type: "function",
                        function: {
                          name: "desktop",
                          arguments: JSON.stringify({
                            steps: [{ action: "click", x: 100, y: 100 }],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              { message: { role: "assistant", content: "原任务完成" } },
            ],
          }),
        };
      },
    );

    const running = bot.ask("帮我整理页面");
    while (!releaseStep) await new Promise((r) => setTimeout(r, 5));
    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(cancels, 0);
    assert.ok(traces.some((t) => t.includes("忽略无关语音")));
    releaseStep();
    await running;
    assert.deepEqual(replies, ["原任务完成"]);
  }

  // 2. Saying '停下动作' while busy stops immediately.
  {
    let releaseStep;
    let cancels = 0;
    const replies = [];
    const bot = new DeepSeek(
      "sk-deepseek-test",
      {
        model: "deepseek-flash",
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel: () => cancels++,
        status() {},
        trace() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: () =>
          new Promise((resolve) => {
            releaseStep = () => resolve("Clicked");
          }),
        done: (text) => replies.push(text),
        error: (err) => assert.fail(err),
      },
      async (url) => {
        if (url.endsWith("/v1/tools/asr"))
          return {
            ok: true,
            status: 200,
            json: async () => ({ text: "停下动作" }),
          };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "c1",
                      type: "function",
                      function: {
                        name: "desktop",
                        arguments: JSON.stringify({
                          steps: [{ action: "click", x: 100, y: 100 }],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        };
      },
    );

    const running = bot.ask("帮我整理页面");
    while (!releaseStep) await new Promise((r) => setTimeout(r, 5));
    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(cancels, 1);
    assert.deepEqual(replies, ["已停止动作"]);
    releaseStep();
    await running;
  }

  // 3. Modifying instruction while busy switches to the new command.
  {
    let releaseStep;
    const prompts = [];
    const replies = [];
    let chatTurn = 0;
    const bot = new DeepSeek(
      "sk-deepseek-test",
      {
        model: "deepseek-flash",
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel() {},
        status() {},
        trace() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: () =>
          new Promise((resolve) => {
            releaseStep = () => resolve("Clicked");
          }),
        done: (text) => replies.push(text),
        error: (err) => assert.fail(err),
      },
      async (url, init) => {
        if (url.endsWith("/v1/tools/asr"))
          return {
            ok: true,
            status: 200,
            json: async () => ({ text: "改成打开飞书并发送消息" }),
          };
        const body = JSON.parse(init.body);
        prompts.push(body.messages.at(-1).content[0].text);
        chatTurn++;
        if (chatTurn === 1)
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "c1",
                        type: "function",
                        function: {
                          name: "desktop",
                          arguments: JSON.stringify({
                            steps: [{ action: "click", x: 100, y: 100 }],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: { role: "assistant", content: "已按修改后的指令执行" },
              },
            ],
          }),
        };
      },
    );

    const running = bot.ask("打开微信");
    while (!releaseStep) await new Promise((r) => setTimeout(r, 5));
    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 40));
    releaseStep();
    await running;
    assert.ok(prompts.some((p) => p.includes("改成打开飞书并发送消息")));
    assert.deepEqual(replies, ["已按修改后的指令执行"]);
  }
});

test("DeepSeek accumulates multi-segment speech into one draft and submits on silence or explicit send/stop", async () => {
  const quiet = Buffer.alloc(640);
  const loud = Buffer.alloc(640, 20);
  const feedVoice = (bot) => {
    for (let i = 0; i < 6; i++) bot.audio(loud);
    for (let i = 0; i < 34; i++) bot.audio(quiet);
  };

  // 1. Two short-paused segments accumulate into one draft and flush as a single message after silence.
  {
    const asrResults = ["帮我打开浏览器", "然后搜索今天上海天气"];
    const prompts = [];
    const drafts = [];
    const replies = [];
    const bot = new DeepSeek(
      "sk-deepseek-test",
      {
        model: "deepseek-flash",
        preferences: "",
        language: "zh-Hans",
        draftSilenceMs: 70,
        arm() {},
        cancel() {},
        status() {},
        activity() {},
        draft: (text) => drafts.push(text),
        trace() {},
        traceClear() {},
        recordCommand() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: async () => "Executed",
        done: (text) => replies.push(text),
        error: (err) => assert.fail(err),
      },
      async (url, init) => {
        if (url.endsWith("/v1/tools/asr"))
          return {
            ok: true,
            status: 200,
            json: async () => ({ text: asrResults.shift() || "" }),
          };
        const body = JSON.parse(init.body);
        prompts.push(body.messages.at(-1).content[0].text);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              { message: { role: "assistant", content: "已合并执行" } },
            ],
          }),
        };
      },
    );

    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(prompts.length, 0);
    assert.equal(drafts.at(-1), "帮我打开浏览器");

    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(prompts.length, 0);
    assert.equal(drafts.at(-1), "帮我打开浏览器，然后搜索今天上海天气");

    await new Promise((r) => setTimeout(r, 110));
    assert.deepEqual(prompts, ["帮我打开浏览器，然后搜索今天上海天气"]);
    assert.deepEqual(replies, ["已合并执行"]);
    bot.close();
  }

  // 2. Explicit '发送' / '停止' flushes immediately without waiting for silence timer.
  {
    const asrResults = ["先把当前页面截屏", "然后发到飞书群里", "发送"];
    const prompts = [];
    const bot = new DeepSeek(
      "sk-deepseek-test",
      {
        model: "deepseek-flash",
        preferences: "",
        language: "zh-Hans",
        draftSilenceMs: 5000,
        arm() {},
        cancel() {},
        status() {},
        activity() {},
        draft() {},
        trace() {},
        traceClear() {},
        recordCommand() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: async () => "Executed",
        done() {},
        error: (err) => assert.fail(err),
      },
      async (url, init) => {
        if (url.endsWith("/v1/tools/asr"))
          return {
            ok: true,
            status: 200,
            json: async () => ({ text: asrResults.shift() || "" }),
          };
        const body = JSON.parse(init.body);
        prompts.push(body.messages.at(-1).content[0].text);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { role: "assistant", content: "好的" } }],
          }),
        };
      },
    );

    feedVoice(bot);
    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(prompts.length, 0);

    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(prompts, ["先把当前页面截屏，然后发到飞书群里"]);
    bot.close();
  }

  // 3. Explicit '取消' discards the draft without submitting anything.
  {
    const asrResults = ["帮我打开计算器", "取消"];
    let chatCalls = 0;
    const drafts = [];
    const bot = new DeepSeek(
      "sk-deepseek-test",
      {
        model: "deepseek-flash",
        preferences: "",
        language: "zh-Hans",
        draftSilenceMs: 60,
        arm() {},
        cancel() {},
        status() {},
        activity() {},
        draft: (text) => drafts.push(text),
        trace() {},
        traceClear() {},
        recordCommand() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: async () => "Executed",
        done() {},
        error: (err) => assert.fail(err),
      },
      async (url) => {
        if (url.endsWith("/v1/tools/asr"))
          return {
            ok: true,
            status: 200,
            json: async () => ({ text: asrResults.shift() || "" }),
          };
        chatCalls++;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { role: "assistant", content: "ok" } }],
          }),
        };
      },
    );

    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 20));
    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(chatCalls, 0);
    assert.equal(drafts.at(-1), "");
    bot.close();
  }
});

test("DeepSeek orchestrates busy follow-ups: merges related speech, queues unrelated tasks, and honors fast non-thinking mode", async () => {
  assert.equal(DeepSeek.draftSilenceMs, 900);
  const sampleBot = new DeepSeek("sk-test", {
    arm() {},
    cancel() {},
    status() {},
    frame: async () => "",
    act: async () => "",
    done() {},
    error() {},
  });
  assert.equal(sampleBot.draftWaitMs("打开微信"), 300);
  assert.equal(sampleBot.draftWaitMs("把这个"), 1800);
  assert.equal(sampleBot.draftWaitMs("帮我查一下今天上海的天气"), 900);
  sampleBot.close();
  const quiet = Buffer.alloc(640);
  const loud = Buffer.alloc(640, 20);
  const feedVoice = (bot) => {
    for (let i = 0; i < 6; i++) bot.audio(loud);
    for (let i = 0; i < 34; i++) bot.audio(quiet);
  };

  // 1. Related follow-up ("然后搜索今天上海天气") merges into the active task.
  {
    let releaseStep;
    const prompts = [];
    const traces = [];
    const replies = [];
    let chatTurn = 0;
    const bot = new DeepSeek(
      "sk-deepseek-test",
      {
        model: "deepseek-flash",
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel() {},
        status() {},
        activity() {},
        draft() {},
        trace: (line) => traces.push(line),
        traceClear() {},
        recordCommand() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: () =>
          new Promise((resolve) => {
            releaseStep = () => resolve("Done step");
          }),
        done: (text) => replies.push(text),
        error: (err) => assert.fail(err),
      },
      async (url, init) => {
        if (url.endsWith("/v1/tools/asr"))
          return {
            ok: true,
            status: 200,
            json: async () => ({ text: "然后搜索今天上海天气" }),
          };
        const body = JSON.parse(init.body);
        prompts.push(body.messages.at(-1).content[0].text);
        chatTurn++;
        if (chatTurn === 1)
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "c1",
                        type: "function",
                        function: {
                          name: "desktop",
                          arguments: JSON.stringify({
                            steps: [{ action: "click", x: 100, y: 100 }],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: { role: "assistant", content: "已合并打开并搜索天气" },
              },
            ],
          }),
        };
      },
    );

    const first = bot.ask("打开浏览器");
    while (!releaseStep) await new Promise((r) => setTimeout(r, 5));
    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 40));
    releaseStep();
    await first;
    assert.ok(traces.some((t) => t.includes("关联合入当前任务")));
    assert.ok(
      prompts.some(
        (p) => p.includes("打开浏览器") && p.includes("然后搜索今天上海天气"),
      ),
    );
    assert.deepEqual(replies, ["已合并打开并搜索天气"]);
    bot.close();
  }

  // 2. Unrelated new task queues behind the running task and runs automatically after it finishes.
  {
    let releaseStep;
    let cancels = 0;
    const prompts = [];
    const traces = [];
    const replies = [];
    let mainTurns = 0;
    const bot = new DeepSeek(
      "sk-deepseek-test",
      {
        model: "deepseek-flash",
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel: () => cancels++,
        status() {},
        activity() {},
        draft() {},
        trace: (line) => traces.push(line),
        traceClear() {},
        recordCommand() {},
        frame: async () => "data:image/jpeg;base64,SCREEN",
        act: () =>
          new Promise((resolve) => {
            releaseStep = () => resolve("Clicked");
          }),
        done: (text) => replies.push(text),
        error: (err) => assert.fail(err),
      },
      async (url, init) => {
        if (url.endsWith("/v1/tools/asr"))
          return {
            ok: true,
            status: 200,
            json: async () => ({ text: "查一下明天北京天气" }),
          };
        const body = JSON.parse(init.body);
        if (body.max_tokens === 16)
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [{ message: { content: "QUEUE" } }],
            }),
          };
        mainTurns++;
        const last = body.messages.at(-1).content;
        if (Array.isArray(last) && last[0]?.text) prompts.push(last[0].text);
        if (mainTurns === 1)
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [
                {
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "q1",
                        type: "function",
                        function: {
                          name: "desktop",
                          arguments: JSON.stringify({
                            steps: [{ action: "click", x: 100, y: 100 }],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          };
        if (mainTurns === 2)
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [
                { message: { role: "assistant", content: "表格整理完成" } },
              ],
            }),
          };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              { message: { role: "assistant", content: "明天北京晴天" } },
            ],
          }),
        };
      },
    );

    const first = bot.ask("帮我整理当前表格");
    while (!releaseStep) await new Promise((r) => setTimeout(r, 5));
    feedVoice(bot);
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(cancels, 0);
    assert.ok(traces.some((t) => t.includes("已加入排队")));
    releaseStep();
    await first;
    await new Promise((r) => setTimeout(r, 40));
    assert.deepEqual(replies, ["表格整理完成", "明天北京晴天"]);
    assert.ok(prompts.includes("查一下明天北京天气"));
    bot.close();
  }
});

test("DeepSeek does not stop at 20 steps during long waits and backs off consecutive wait durations", async () => {
  const waitDurations = [];
  const replies = [];
  let round = 0;
  const bot = new DeepSeek(
    "sk-deepseek-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      trace() {},
      frame: async () => "data:image/jpeg;base64,SCREEN",
      act: async (steps) => {
        if (steps[0].action === "wait") waitDurations.push(steps[0].seconds);
        return "Executed";
      },
      done: (text) => replies.push(text),
      error: (err) => assert.fail(err),
    },
    async () => {
      round++;
      if (round <= 25) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    {
                      id: "w" + round,
                      type: "function",
                      function: {
                        name: "desktop",
                        arguments: JSON.stringify({
                          steps: [{ action: "wait" }],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            { message: { role: "assistant", content: "视频压缩完成" } },
          ],
        }),
      };
    },
  );

  await bot.ask("帮我把视频压缩一下");
  assert.equal(waitDurations.length, 25);
  assert.deepEqual(waitDurations.slice(0, 5), [0.5, 1.5, 3, 5, 5]);
  assert.deepEqual(replies, ["视频压缩完成"]);
  bot.close();
});
