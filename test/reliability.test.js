const assert = require("node:assert/strict");
const test = require("node:test");

const { local, validate } = require("../app/commands");
const { DeepSeek } = require("../app/deepseek");

test("local fast path matches quit/close app commands in Chinese and English", () => {
  assert.deepEqual(local("关闭 Antigravity 客户端应用（agy）", "zh-CN"), {
    action: "quit",
    text: "antigravity",
  });
  assert.deepEqual(local("退出微信", "zh-CN"), {
    action: "quit",
    text: "wechat",
  });
  assert.deepEqual(local("关掉谷歌浏览器客户端", "zh-CN"), {
    action: "quit",
    text: "chrome",
  });
  assert.deepEqual(local("close chrome", "en"), {
    action: "quit",
    text: "chrome",
  });
  assert.deepEqual(local("quit the cursor app", "en"), {
    action: "quit",
    text: "cursor",
  });
  assert.equal(local("关闭这个弹窗", "zh-CN"), undefined);
  assert.deepEqual(validate([{ action: "quit", text: "antigravity" }]), [
    { action: "quit", text: "antigravity" },
  ]);
  assert.throws(
    () => validate([{ action: "quit", text: "desktop" }]),
    /Unsupported app/,
  );
});

test("DeepSeek retries empty model responses and disables thinking on retry", async () => {
  const bodies = [];
  const answers = [];
  const errors = [];
  let calls = 0;

  const client = new DeepSeek(
    "sk-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
      activeApp: async () => "Antigravity",
      act: async () => "Executed",
      done: (msg) => answers.push(msg),
      error: (msg) => errors.push(msg),
      status: () => {},
      trace: () => {},
    },
    async (_, init) => {
      calls++;
      bodies.push(JSON.parse(init.body));
      if (calls < 3) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "" } }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "已完成。" } }],
        }),
        { status: 200 },
      );
    },
  );

  await client.ask("帮我检查屏幕");
  assert.equal(calls, 3);
  assert.deepEqual(answers, ["已完成。"]);
  assert.deepEqual(errors, []);
  assert.equal(bodies[0].thinking.type, "enabled");
  assert.equal(bodies[1].thinking.type, "disabled");
  assert.equal(bodies[2].thinking.type, "disabled");
  assert.match(
    JSON.stringify(bodies[0].messages),
    /Active frontmost app: Antigravity/,
  );
});

test("DeepSeek fails after 3 consecutive empty responses", async () => {
  const errors = [];
  let calls = 0;

  const client = new DeepSeek(
    "sk-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
      act: async () => "Executed",
      done: () => {},
      error: (msg) => errors.push(msg),
      status: () => {},
      trace: () => {},
    },
    async () => {
      calls++;
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "   " } }],
        }),
        { status: 200 },
      );
    },
  );

  await client.ask("帮我点一下");
  assert.equal(calls, 3);
  assert.deepEqual(errors, ["No answer from this model."]);
});

test("DeepSeek warns on repeated clicks and aborts on 5th consecutive click", async () => {
  const errors = [];
  const toolFeedbacks = [];
  let round = 0;

  const client = new DeepSeek(
    "sk-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
      act: async () => "Executed",
      done: () => {},
      error: (msg) => errors.push(msg),
      status: () => {},
      trace: () => {},
    },
    async (_, init) => {
      round++;
      const parsed = JSON.parse(init.body);
      const lastTool = [...parsed.messages]
        .reverse()
        .find((m) => m.role === "tool");
      if (lastTool) toolFeedbacks.push(lastTool.content);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call_" + round,
                    type: "function",
                    function: {
                      name: "desktop",
                      arguments: JSON.stringify({
                        steps: [{ action: "click", x: 782, y: 502 }],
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
    },
  );

  await client.ask("点这里");
  assert.equal(round, 5);
  assert.match(toolFeedbacks[2], /请勿继续重复点击同一位置/);
  assert.match(errors[0], /重复点击同一位置/);
});

test("function keys f1-f12 are supported in shortcuts, linux chords, and native key map", () => {
  const { chord } = require("../app/linux");
  assert.deepEqual(local("press primary+f3", "en"), {
    action: "press",
    text: "primary+f3",
  });
  assert.deepEqual(local("press f12", "en"), {
    action: "press",
    text: "f12",
  });
  assert.deepEqual(chord("primary+f3"), { mods: ["ctrl"], key: "F3" });
  assert.deepEqual(chord("f12"), { mods: [], key: "F12" });

  if (process.platform === "darwin" || process.platform === "win32") {
    const { keys } = require("../app/native");
    for (let i = 1; i <= 12; i++) {
      const entry = keys["f" + i];
      assert.ok(Array.isArray(entry) && entry.length === 2, `f${i} missing`);
      assert.equal(entry[1], 111 + i, `f${i} Windows VK`);
    }
  }
});

test("DeepSeek emits human-friendly doing/next progress traces instead of raw response timings", async () => {
  const traces = [];
  const statuses = [];
  const actCalls = [];
  const answers = [];
  let round = 0;

  const client = new DeepSeek(
    "sk-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
      act: async (steps, localOnly, quiet) => {
        actCalls.push({ steps, localOnly, quiet });
        return "Executed";
      },
      done: (msg) => answers.push(msg),
      error: (msg) => assert.fail("Unexpected error: " + msg),
      status: (s) => statuses.push(s),
      trace: (t) => traces.push(t),
    },
    async () => {
      round++;
      if (round === 1) {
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
                          doing: "正在右键桌面空白处",
                          next: "接下来需要选择「使用叠放」",
                          steps: [{ action: "right_click", x: 200, y: 200 }],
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
            { message: { role: "assistant", content: "桌面已整理好。" } },
          ],
        }),
        { status: 200 },
      );
    },
  );

  await client.ask("帮我整理桌面");
  assert.deepEqual(answers, ["桌面已整理好。"]);
  assert.equal(actCalls[0].quiet, true);
  assert.ok(traces.includes("正在做：正在右键桌面空白处"));
  assert.ok(traces.includes("接下来：接下来需要选择「使用叠放」"));
  assert.ok(statuses.includes("正在右键桌面空白处"));
  assert.ok(!traces.some((t) => /响应 ·/.test(t)));
  assert.ok(!traces.some((t) => t.includes("重新查看屏幕")));
});

test("local fast path matches tidy desktop commands in Chinese and English", () => {
  for (const phrase of [
    "帮我整理桌面",
    "帮我整理我的桌面",
    "整理一下桌面",
    "tidy desktop",
    "organize my desktop",
  ]) {
    assert.deepEqual(local(phrase, "zh-CN"), { action: "tidy_desktop" });
  }
  assert.deepEqual(validate([{ action: "tidy_desktop" }]), [
    { action: "tidy_desktop" },
  ]);
});

test("DeepSeek warns and aborts on repeated identical non-click actions", async () => {
  const errors = [];
  const toolFeedbacks = [];
  let round = 0;

  const client = new DeepSeek(
    "sk-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
      act: async () => "Executed",
      done: () => {},
      error: (msg) => errors.push(msg),
      status: () => {},
      trace: () => {},
    },
    async (_, init) => {
      round++;
      const parsed = JSON.parse(init.body);
      const lastTool = [...parsed.messages]
        .reverse()
        .find((m) => m.role === "tool");
      if (lastTool) toolFeedbacks.push(lastTool.content);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                tool_calls: [
                  {
                    id: "call_" + round,
                    type: "function",
                    function: {
                      name: "desktop",
                      arguments: JSON.stringify({
                        steps: [{ action: "open", text: "files" }],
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
    },
  );

  await client.ask("整理一下");
  assert.equal(round, 5);
  assert.match(toolFeedbacks[2], /连续执行相同的操作多次/);
  assert.match(errors[0], /避免兜圈/);
});

test("ChatCompletions handles sync, throwing, and async screenContext callbacks safely", async () => {
  for (const [label, screenContext, expectText] of [
    ["sync empty", () => "", null],
    ["sync summary", () => "Displays: 2 (primary 1440x900)", /Displays: 2/],
    [
      "sync throw",
      () => {
        throw Error("sync boom");
      },
      null,
    ],
    ["async summary", async () => "Displays: async 2", /Displays: async 2/],
  ]) {
    const seenBodies = [];
    const answers = [];
    const errors = [];
    const client = new DeepSeek(
      "sk-test",
      {
        model: "deepseek-flash",
        preferences: "",
        language: "zh-Hans",
        arm() {},
        cancel() {},
        frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
        screenContext,
        act: async () => "Executed",
        done: (msg) => answers.push(msg),
        error: (msg) => errors.push(msg),
        status() {},
        trace() {},
      },
      async (_, init) => {
        seenBodies.push(JSON.parse(init.body));
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "完成" } }],
          }),
          { status: 200 },
        );
      },
    );

    await client.ask("点击屏幕测试 " + label);
    assert.deepEqual(errors, [], label);
    assert.deepEqual(answers, ["完成"], label);
    if (expectText) {
      assert.match(JSON.stringify(seenBodies[0].messages), expectText, label);
    }
  }
});

test("local fast path matches close_chrome_tabs only for explicit other tabs, not inactive/discarded tabs", () => {
  for (const phrase of [
    "关闭 Chrome 其他标签页",
    "帮我清理 Chrome 其余的标签页",
    "close all other chrome tabs",
    "close remaining chrome tabs",
  ]) {
    assert.deepEqual(local(phrase, "zh-CN"), { action: "close_chrome_tabs" });
  }
  for (const phrase of [
    "帮我清理 Chrome 不活跃的标签页",
    "去给chrome 中不活跃的标签页 关掉",
    "close inactive chrome tabs",
  ]) {
    assert.equal(local(phrase, "zh-CN"), undefined);
  }
  assert.deepEqual(validate([{ action: "close_chrome_tabs" }]), [
    { action: "close_chrome_tabs" },
  ]);
});

test("complex desktop tasks generate a 3-5 step plan before executing", async () => {
  const traces = [];
  const bodies = [];
  const answers = [];
  let calls = 0;

  const client = new DeepSeek(
    "sk-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
      act: async () => "Executed",
      done: (msg) => answers.push(msg),
      error: (msg) => assert.fail("Unexpected error: " + msg),
      status() {},
      trace: (t) => traces.push(t),
    },
    async (_, init) => {
      calls++;
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content:
                    "1. 打开访达中的下载目录\n2. 双击 Gemini 安装包\n3. 将应用拖入应用程序文件夹",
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
            { message: { role: "assistant", content: "已按计划安装完成。" } },
          ],
        }),
        { status: 200 },
      );
    },
  );

  await client.ask("我刚下载了 gemini app 帮我安装");
  assert.deepEqual(answers, ["已按计划安装完成。"]);
  assert.equal(calls, 2);
  assert.equal(bodies[0].tools, undefined);
  assert.ok(traces.some((t) => t.includes("📋 执行计划：")));
  assert.match(
    JSON.stringify(bodies[1].messages),
    /Execution plan \(follow step by step\):/,
  );
});
