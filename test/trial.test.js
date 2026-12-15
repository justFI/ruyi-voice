const test = require("node:test");
const assert = require("node:assert/strict");
const {
  TRIAL_DURATION_MS,
  ensureTrial,
  trialStatus,
  TrialDeepSeek,
} = require("../app/trial");
const { local } = require("../app/commands");

test("Ruyi wake phrases work alongside Opensky local commands", () => {
  assert.deepEqual(local("Hey Ruyi, open Chrome"), {
    action: "open",
    text: "chrome",
  });
  assert.deepEqual(local("Ruyi, please open my Downloads folder."), {
    action: "open",
    text: "downloads",
  });
});

test("10-minute DeepSeek trial tracks remaining time, sends device header without API key, and blocks after expiry", async () => {
  const t0 = 1_700_000_000_000;
  const { config, changed, status } = ensureTrial({}, t0, {});
  assert.equal(changed, true);
  assert.ok(config.trialDeviceId);
  assert.equal(status.remainingMs, TRIAL_DURATION_MS);
  assert.equal(status.formatted, "10:00");
  assert.equal(status.expired, false);

  const mid = trialStatus(config, t0 + 150_000, {});
  assert.equal(mid.formatted, "07:30");
  assert.equal(mid.expired, false);

  const ended = trialStatus(config, t0 + TRIAL_DURATION_MS + 1000, {});
  assert.equal(ended.expired, true);
  assert.equal(ended.formatted, "00:00");

  const calls = [];
  const replies = [];
  const client = new TrialDeepSeek(
    null,
    {
      model: "deepseek-flash",
      preferences: "",
      language: "en",
      trialEndpoint: "https://ruyi-trial.example.workers.dev",
      trialDeviceId: config.trialDeviceId,
      getTrialRemaining: () => 300_000,
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,SCREEN",
      act: async () => "Executed",
      done: (text) => replies.push(text),
      error: (err) => assert.fail(err),
    },
    async (url, init) => {
      calls.push({ url, headers: init.headers });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { role: "assistant", content: "Trial reply" } }],
        }),
      };
    },
  );

  await client.ask("What is on my screen?");
  assert.equal(
    calls[0].url,
    "https://ruyi-trial.example.workers.dev/v1/chat/completions",
  );
  assert.equal(calls[0].headers["X-Ruyi-Device"], config.trialDeviceId);
  assert.equal(calls[0].headers.Authorization, undefined);
  assert.deepEqual(replies, ["Trial reply"]);

  let expiredNotified = false;
  const errors = [];
  const expiredClient = new TrialDeepSeek(
    null,
    {
      model: "deepseek-flash",
      preferences: "",
      language: "en",
      trialEndpoint: "https://ruyi-trial.example.workers.dev",
      trialDeviceId: config.trialDeviceId,
      getTrialRemaining: () => 0,
      onTrialExpired: () => (expiredNotified = true),
      arm() {},
      cancel() {},
      status() {},
      frame: async () => "data:image/jpeg;base64,SCREEN",
      act: async () => "Executed",
      done() {},
      error: (msg) => errors.push(msg),
    },
    async () => assert.fail("Expired trial should not call network"),
  );
  await expiredClient.ask("Still works?");
  assert.equal(expiredNotified, true);
  assert.match(errors[0], /10-minute DeepSeek free trial has ended/);
});
