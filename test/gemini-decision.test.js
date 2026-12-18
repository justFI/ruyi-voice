const assert = require("node:assert/strict");
const test = require("node:test");

const {
  DECISIONS_ENDPOINT,
  DECISION_MODEL,
  classifyBusySpeechWithDecision2,
} = require("../app/gemini-decision");
const { Magpie } = require("../app/magpie");
const { saveConfig, readKey, credentials } = require("../app/providers");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from("enc:" + text, "utf8"),
  decryptString: (buf) => {
    const s = buf.toString("utf8");
    return s.startsWith("enc:") ? s.slice(4) : s;
  },
};

test("saveConfig stores and removes geminiSecret independently of active provider", () => {
  const saved = saveConfig(
    {},
    {
      provider: "magpie",
      model: "cursor/gemini-4-hydrogen@300k",
      magpieUrl: "http://127.0.0.1:3425/v1",
      geminiKey: "AIzaTestDecisionKey",
      preferences: "",
      language: "zh-Hans",
    },
    storage,
    {},
  );
  assert.equal(saved.provider, "magpie");
  assert.equal(readKey("gemini", saved, storage, {}), "AIzaTestDecisionKey");
  assert.deepEqual(credentials(saved, {}).gemini, { saved: true, env: null });

  assert.throws(
    () =>
      saveConfig(
        saved,
        {
          provider: "magpie",
          model: "cursor/gemini-4-hydrogen@300k",
          geminiKey: "sk-wrong-prefix",
          preferences: "",
        },
        storage,
        {},
      ),
    /Gemini API key/,
  );

  const removed = saveConfig(
    saved,
    {
      provider: "magpie",
      model: "cursor/gemini-4-hydrogen@300k",
      removeGeminiKey: true,
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(readKey("gemini", removed, storage, {}), "");
  assert.deepEqual(credentials(removed, {}).gemini, {
    saved: false,
    env: null,
  });
});

test("classifyBusySpeechWithDecision2 calls Gemini Decisions API with gemini-decision-2", async () => {
  const seen = [];
  const verdict = await classifyBusySpeechWithDecision2({
    apiKey: "AIzaDecisionKey",
    heard: "啊，帮我总结前10条消息",
    goal: "在 Chrome 里打开 Twitter",
    request: async (url, init) => {
      seen.push({
        url,
        headers: init.headers,
        body: JSON.parse(init.body),
      });
      return new Response(
        JSON.stringify({
          answers: {
            relation: {
              type: "choice",
              choice: "QUEUE",
              confidence: 0.96,
            },
          },
        }),
        { status: 200 },
      );
    },
  });

  assert.equal(verdict, "QUEUE");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, DECISIONS_ENDPOINT);
  assert.equal(seen[0].headers["x-goog-api-key"], "AIzaDecisionKey");
  assert.equal(seen[0].body.model, DECISION_MODEL);
  assert.equal(seen[0].body.questions.relation.type, "choice");
  assert.equal(seen[0].body.questions.relation.options, undefined);
  assert.deepEqual(Object.keys(seen[0].body.questions.relation.criteria), [
    "STOP",
    "MERGE",
    "QUEUE",
    "CONFLICT",
    "IGNORE",
  ]);
  assert.equal(seen[0].body.input[0].type, "text");
});

test("Magpie classifyBusySpeech prefers Decision 2 when Gemini key exists and falls back on error", async () => {
  const calls = [];
  const client = new Magpie(
    "",
    {
      model: "cursor/gemini-4-hydrogen@300k",
      magpieUrl: "http://127.0.0.1:3425/v1",
      getGeminiKey: () => "AIzaDecisionKey",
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
    async (url) => {
      calls.push(url);
      if (url === DECISIONS_ENDPOINT) {
        if (calls.filter((u) => u === DECISIONS_ENDPOINT).length === 1) {
          return new Response(
            JSON.stringify({
              answers: { relation: { choice: "QUEUE" } },
            }),
            { status: 200 },
          );
        }
        return new Response("upstream error", { status: 500 });
      }
      if (url === "http://127.0.0.1:3425/v1/chat/completions") {
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: "assistant", content: "MERGE" } }],
          }),
          { status: 200 },
        );
      }
      throw Error("Unexpected URL: " + url);
    },
  );

  // 1st call: Decision 2 succeeds, Magpie gateway is NOT called
  const v1 = await client.classifyBusySpeech(
    "帮我总结前10条消息",
    "打开 Twitter",
    new AbortController().signal,
  );
  assert.equal(v1, "QUEUE");
  assert.deepEqual(calls, [DECISIONS_ENDPOINT]);

  // 2nd call: Decision 2 returns 500, falls back to Magpie /chat/completions
  const v2 = await client.classifyBusySpeech(
    "点开第一条消息看看",
    "打开 Twitter",
    new AbortController().signal,
  );
  assert.equal(v2, "MERGE");
  assert.deepEqual(calls, [
    DECISIONS_ENDPOINT,
    DECISIONS_ENDPOINT,
    "http://127.0.0.1:3425/v1/chat/completions",
  ]);
});

test("main loop uses Decision 2 on every round, emits trace receipts, and reports errors", async () => {
  const seenUrls = [];
  const decisionBodies = [];
  const chatBodies = [];
  const traces = [];
  const answers = [];
  let chatRound = 0;

  const client = new Magpie(
    "",
    {
      model: "cursor/gemini-4-hydrogen@300k",
      magpieUrl: "http://127.0.0.1:3425/v1",
      getGeminiKey: () => "AIzaLoopKey",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      trace: (t) => traces.push(t),
      frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
      act: async () => "Executed",
      done: (msg) => answers.push(msg),
      error: (msg) => assert.fail("Unexpected error: " + msg),
    },
    async (url, init) => {
      seenUrls.push(url);
      if (url === DECISIONS_ENDPOINT) {
        decisionBodies.push(JSON.parse(init.body));
        if (decisionBodies.length === 1) {
          return new Response(
            JSON.stringify({
              answers: {
                goal_status: { choice: "CONTINUE" },
                next_action: { choice: "UI_CLICK" },
              },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            answers: {
              goal_status: { choice: "CONTINUE" },
              next_action: { choice: "KEYBOARD_SHORTCUT" },
            },
          }),
          { status: 200 },
        );
      }
      if (url === "http://127.0.0.1:3425/v1/chat/completions") {
        chatRound++;
        chatBodies.push(JSON.parse(init.body));
        if (chatRound === 1) {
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
                            doing: "正在点击窗口",
                            steps: [{ action: "click", x: 100, y: 100 }],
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
            choices: [{ message: { role: "assistant", content: "已完成。" } }],
          }),
          { status: 200 },
        );
      }
      throw Error("Unexpected URL: " + url);
    },
  );

  await client.ask("点击窗口并按下回车");
  assert.deepEqual(answers, ["已完成。"]);
  assert.deepEqual(seenUrls, [
    DECISIONS_ENDPOINT,
    "http://127.0.0.1:3425/v1/chat/completions",
    DECISIONS_ENDPOINT,
    "http://127.0.0.1:3425/v1/chat/completions",
  ]);
  assert.ok(traces.includes("🧠 Decision 2：CONTINUE / UI_CLICK"));
  assert.ok(traces.includes("🧠 Decision 2：CONTINUE / KEYBOARD_SHORTCUT"));
  assert.equal(decisionBodies[0].input[0].type, "text");
  assert.deepEqual(decisionBodies[0].input[1], {
    type: "image",
    mime_type: "image/jpeg",
    data: "ZmFrZQ==",
    resolution: "low",
  });
  assert.equal(decisionBodies[0].input[1].inline_data, undefined);
  assert.equal(decisionBodies[0].questions.goal_status.options, undefined);
  assert.equal(decisionBodies[0].questions.next_action.options, undefined);
  assert.deepEqual(
    Object.keys(decisionBodies[0].questions.goal_status.criteria),
    ["DONE", "CONTINUE", "STUCK"],
  );
  assert.deepEqual(
    Object.keys(decisionBodies[0].questions.next_action.criteria),
    ["UI_CLICK", "KEYBOARD_SHORTCUT", "APP_ACTION", "WAIT", "ASK_USER"],
  );
  assert.match(
    JSON.stringify(chatBodies[1].messages),
    /Decision 2 评估：状态=CONTINUE，建议动作=KEYBOARD_SHORTCUT/,
  );

  // Also verify failed Decision 2 emits visible trace instead of silent fallback
  const errTraces = [];
  const errAnswers = [];
  const errClient = new Magpie(
    "",
    {
      model: "cursor/gemini-4-hydrogen@300k",
      magpieUrl: "http://127.0.0.1:3425/v1",
      getGeminiKey: () => "AIzaBadKey",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      trace: (t) => errTraces.push(t),
      frame: async () => "data:image/jpeg;base64,ZmFrZQ==",
      act: async () => "Executed",
      done: (msg) => errAnswers.push(msg),
      error: (msg) => assert.fail("Unexpected error: " + msg),
    },
    async (url) => {
      if (url === DECISIONS_ENDPOINT) {
        return new Response(
          JSON.stringify({ error: { message: "API key not valid" } }),
          { status: 400 },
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
  await errClient.ask("点击窗口并按下回车");
  assert.deepEqual(errAnswers, ["已完成。"]);
  assert.ok(
    errTraces.some((t) =>
      t.includes("⚠️ Decision 2 未生效：HTTP 400: API key not valid"),
    ),
  );
});
