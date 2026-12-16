const assert = require("node:assert/strict");
const test = require("node:test");

const {
  CustomOpenAI,
  fetchCustomModels,
  customModelsFilter,
} = require("../app/custom");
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
