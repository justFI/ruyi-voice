const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  saveConfig,
  connectionRelevantChange,
  shouldStopOnSave,
} = require("../app/providers");

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from("enc:" + s, "utf8"),
  decryptString: (b) => {
    const str = b.toString("utf8");
    return str.startsWith("enc:") ? str.slice(4) : str;
  },
};

test("busy + non-connection preference/personality/language/slow changes do not stop running tasks", () => {
  const base = saveConfig(
    {},
    {
      provider: "magpie",
      model: "cursor/gemini-4-hydrogen@300k",
      magpieUrl: "http://127.0.0.1:3425/v1",
      preferences: "默认偏好",
      personality: "默认人格",
      language: "zh-Hans",
      slow: false,
      autoListen: false,
    },
    storage,
    {},
  );

  const updated = saveConfig(
    base,
    {
      provider: "magpie",
      model: "cursor/gemini-4-hydrogen@300k",
      magpieUrl: "http://127.0.0.1:3425/v1/",
      preferences: "说话更自然随意一些",
      personality: "你是更有幽默感的如意",
      language: "en",
      slow: true,
      autoListen: true,
      ttsEnabled: false,
      ttsVoice: "luchuan",
      ttsSpeed: 1.15,
    },
    storage,
    {},
  );

  assert.equal(updated.ttsEnabled, false);
  assert.equal(updated.ttsVoice, "luchuan");
  assert.equal(updated.ttsSpeed, 1.15);
  assert.equal(connectionRelevantChange(base, updated, {}), false);
  assert.equal(shouldStopOnSave(base, updated, { busy: true, env: {} }), false);

  // Also ensure implicit default magpieUrl vs explicit default magpieUrl is not treated as a change
  const implicitDefault = { ...base };
  delete implicitDefault.magpieUrl;
  assert.equal(connectionRelevantChange(implicitDefault, updated, {}), false);
  assert.equal(
    shouldStopOnSave(implicitDefault, updated, { busy: true, env: {} }),
    false,
  );
});

test("busy + connection-relevant changes (provider, model, key, url, split models, speed) trigger stop", () => {
  const base = saveConfig(
    {},
    {
      provider: "deepseek",
      model: "deepseek-flash",
      key: "sk-ds-1",
      preferences: "",
      language: "zh-Hans",
    },
    storage,
    {},
  );

  // Provider change
  const switchedProvider = saveConfig(
    base,
    {
      provider: "magpie",
      model: "cursor/gemini-4-hydrogen@300k",
      magpieUrl: "http://127.0.0.1:3425/v1",
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(connectionRelevantChange(base, switchedProvider, {}), true);
  assert.equal(
    shouldStopOnSave(base, switchedProvider, { busy: true, env: {} }),
    true,
  );

  // API key change
  const changedKey = saveConfig(
    base,
    {
      provider: "deepseek",
      model: "deepseek-flash",
      key: "sk-ds-2",
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(connectionRelevantChange(base, changedKey, {}), true);
  assert.equal(
    shouldStopOnSave(base, changedKey, { busy: true, env: {} }),
    true,
  );

  // API key removal
  const removedKey = saveConfig(
    base,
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
  assert.equal(connectionRelevantChange(base, removedKey, {}), true);

  // Model / chatModel / taskModel change
  const changedChatModel = saveConfig(
    base,
    {
      provider: "deepseek",
      model: "deepseek-flash",
      chatModel: "deepseek-chat",
      key: "",
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(connectionRelevantChange(base, changedChatModel, {}), true);

  // URL change on custom provider
  const customBase = saveConfig(
    {},
    {
      provider: "custom",
      model: "cursor/gemini-4-hydrogen@300k",
      customUrl: "http://127.0.0.1:3425/v1",
      key: "",
      preferences: "",
    },
    storage,
    {},
  );
  const customMoved = saveConfig(
    customBase,
    {
      provider: "custom",
      model: "cursor/gemini-4-hydrogen@300k",
      customUrl: "http://127.0.0.1:4000/v1",
      key: "",
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(connectionRelevantChange(customBase, customMoved, {}), true);

  // Speed tier change on chatgpt
  const codexBase = saveConfig(
    {},
    {
      provider: "chatgpt",
      model: "gpt-5",
      speed: "",
      preferences: "",
    },
    storage,
    {},
  );
  const codexFast = saveConfig(
    codexBase,
    {
      provider: "chatgpt",
      model: "gpt-5",
      speed: "priority",
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(connectionRelevantChange(codexBase, codexFast, {}), true);

  // OpenCode Go auto-applies optimal balanced preset when given only an API key
  const opencodeAuto = saveConfig(
    {},
    {
      provider: "opencode",
      key: "oc_sk_test_123",
      preferences: "",
    },
    storage,
    {},
  );
  assert.equal(opencodeAuto.opencodePreset, "balanced");
  assert.equal(opencodeAuto.models.opencode, "deepseek-v4.1-flash");
  assert.equal(opencodeAuto.taskModels.opencode, "deepseek-v4.1-flash");
  assert.equal(opencodeAuto.chatModels.opencode, "mimo-v2.6-flash");

  // Reject oc_sk_ keys on unrelated providers
  assert.throws(
    () =>
      saveConfig(
        {},
        {
          provider: "deepseek",
          model: "deepseek-flash",
          key: "oc_sk_wrong_provider",
          preferences: "",
        },
        storage,
        {},
      ),
    /OpenCode Go/,
  );
});

test("idle save keeps original stop behavior even for non-connection changes", () => {
  const base = saveConfig(
    {},
    {
      provider: "magpie",
      model: "cursor/gemini-4-hydrogen@300k",
      magpieUrl: "http://127.0.0.1:3425/v1",
      preferences: "旧偏好",
    },
    storage,
    {},
  );
  const updated = saveConfig(
    base,
    {
      provider: "magpie",
      model: "cursor/gemini-4-hydrogen@300k",
      magpieUrl: "http://127.0.0.1:3425/v1",
      preferences: "新偏好",
    },
    storage,
    {},
  );
  assert.equal(connectionRelevantChange(base, updated, {}), false);
  assert.equal(shouldStopOnSave(base, updated, { busy: false, env: {} }), true);
});

test("openSettings and closeSettings preserve running tasks and trace UI", () => {
  const setupSrc = fs.readFileSync(
    path.join(__dirname, "../app/setup.js"),
    "utf8",
  );
  const mainSrc = fs.readFileSync(
    path.join(__dirname, "../app/main.js"),
    "utf8",
  );

  const openFn =
    /async function openSettings\([\s\S]*?\n\}/.exec(setupSrc)?.[0] || "";
  assert.ok(openFn, "openSettings function must exist");
  assert.ok(
    openFn.includes('sky.send("settingsOpen")'),
    "openSettings must notify main via settingsOpen instead of stop",
  );
  assert.ok(
    !openFn.includes('sky.send("stop")'),
    "openSettings must not unconditionally stop running tasks",
  );
  assert.ok(
    !openFn.includes("clearTrace()"),
    "openSettings must not clear trace items of a running task",
  );

  const closeFn =
    /function closeSettings\([\s\S]*?\n\}/.exec(setupSrc)?.[0] || "";
  assert.ok(closeFn, "closeSettings function must exist");
  assert.ok(
    !closeFn.includes('sky.send("stop")'),
    "closeSettings must not trigger stop",
  );
  assert.ok(
    closeFn.includes('$("trace").hidden = !$("trace").childElementCount'),
    "closeSettings must restore preserved trace list when non-empty",
  );

  assert.match(
    mainSrc,
    /ipcMain\.on\("settingsOpen",\s*\(\)\s*=>\s*\{\s*if\s*\(voice\s*&&\s*!busy\)\s*stop\(\);\s*\}\);/,
    "main.js settingsOpen must only stop idle voice listening, never a busy task",
  );
});
