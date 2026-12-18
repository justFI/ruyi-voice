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
  assert.deepEqual(seen[0].body.questions.relation.options, [
    "STOP",
    "MERGE",
    "QUEUE",
    "CONFLICT",
    "IGNORE",
  ]);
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
