const { languageCode } = require("./languages");
const { normalizeTtsVoice, normalizeTtsSpeed } = require("./tts");
const {
  DEFAULT_OPENCODE_PRESET,
  resolveOpenCodePreset,
} = require("./opencode");
const DEFAULT_PREFERENCES =
  "日常聊天时自然口语、有观点、可以接梗，也可以自然联系我们之前聊过的事；执行桌面操作任务时简短干脆、直接给结果，不复述过程。";
function preferencesText(config = {}) {
  const text =
    typeof config.preferences === "string" ? config.preferences.trim() : "";
  return text || DEFAULT_PREFERENCES;
}
const { localModel, studioId } = require("./local-services");
const names = {
  api: "OpenAI",
  vercel: "Vercel AI Gateway",
  openrouter: "OpenRouter",
  routerlive: "OpenRouter",
  gemini: "Google Gemini",
  deepseek: "DeepSeek",
  opencode: "OpenCode Go",
  custom: "Custom OpenAI",
};
const slots = {
  api: "secret",
  vercel: "gatewaySecret",
  openrouter: "routerSecret",
  routerlive: "routerSecret",
  gemini: "geminiSecret",
  deepseek: "deepseekSecret",
  opencode: "opencodeSecret",
  custom: "customSecret",
};
const variables = {
  api: "OPENAI_API_KEY",
  vercel: "AI_GATEWAY_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  routerlive: "OPENROUTER_API_KEY",
  gemini: "GEMINI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  opencode: "OPENCODE_API_KEY",
  custom: "CUSTOM_API_KEY",
};
const liveModels = {
  gemini: ["gemini-4-live", "gemini-3.8-live"],
  routerlive: ["google/gemini-3.8-live"],
};
const defaults = {
  api: "gpt-realtime-2.1",
  vercel: "google/gemini-4-neon-fast",
  openrouter: "google/gemini-4-neon",
  gemini: liveModels.gemini[0],
  routerlive: liveModels.routerlive[0],
  trial: "deepseek-flash",
  deepseek: "deepseek-flash",
  opencode: "deepseek-v4.1-flash",
  ollama: "qwen3-vl:2b-instruct",
  studio: "",
  minicpm: "MiniCPM-o 4.5",
  chatgpt: "",
  custom: "cursor/gemini-4-hydrogen@300k",
  magpie: "cursor/gemini-4-hydrogen@300k",
};

// Keep an explicit choice, including a subscription or local model, across launches.
function availableKey(config, env = process.env) {
  return ["gemini", "opencode", "api", "openrouter", "vercel", "deepseek"].find(
    (id) => env[variables[id]] || config[slots[id]],
  );
}
function modelSettings(config, env = process.env) {
  return {
    ...defaults,
    ollama: config.model || defaults.ollama,
    api: env.OPENSKY_MODEL || defaults.api,
    ...config.models,
  };
}
function isValidModelId(id, model) {
  if (typeof model !== "string" || !model.trim()) return false;
  if (id === "studio") return Boolean(studioId(model));
  if (id === "minicpm") return model === defaults.minicpm;
  return /^[~@a-zA-Z0-9._:/-]{1,160}$/.test(model);
}
function resolveModelsForProvider(id, config = {}, env = process.env) {
  const defaultModel = modelSettings(config, env)[id] || "";
  const preset =
    id === "opencode" && config.opencodePreset !== "custom"
      ? resolveOpenCodePreset(config.opencodePreset)
      : null;
  const chatOverride =
    config.chatModels?.[id] || config.chatModel || preset?.chatModel || "";
  const taskOverride =
    config.taskModels?.[id] || config.taskModel || preset?.taskModel || "";
  return {
    model: defaultModel || preset?.model || "",
    chatModel:
      typeof chatOverride === "string" && chatOverride.trim()
        ? chatOverride.trim()
        : defaultModel,
    taskModel:
      typeof taskOverride === "string" && taskOverride.trim()
        ? taskOverride.trim()
        : defaultModel,
  };
}
function effectiveProvider(config = {}, env = process.env) {
  return config.provider || availableKey(config, env) || "trial";
}
function connectionRelevantChange(prev = {}, next = {}, env = process.env) {
  const prevProvider = effectiveProvider(prev, env);
  const nextProvider = effectiveProvider(next, env);
  if (prevProvider !== nextProvider) return true;

  const prevModels = resolveModelsForProvider(prevProvider, prev, env);
  const nextModels = resolveModelsForProvider(nextProvider, next, env);
  if (
    prevModels.model !== nextModels.model ||
    prevModels.chatModel !== nextModels.chatModel ||
    prevModels.taskModel !== nextModels.taskModel
  ) {
    return true;
  }

  const slot = slots[nextProvider];
  if (slot && (prev[slot] || "") !== (next[slot] || "")) return true;
  if (
    nextProvider === "magpie" &&
    (prev.deepseekSecret || "") !== (next.deepseekSecret || "")
  ) {
    return true;
  }

  const normUrl = (url, fallback) =>
    (typeof url === "string" && url.trim() ? url.trim() : fallback).replace(
      /\/+$/,
      "",
    );
  if (nextProvider === "custom") {
    const fallback = "http://127.0.0.1:3425/v1";
    if (normUrl(prev.customUrl, fallback) !== normUrl(next.customUrl, fallback))
      return true;
  }
  if (nextProvider === "magpie") {
    const fallback = env.MAGPIE_BASE_URL || "http://127.0.0.1:3425/v1";
    if (normUrl(prev.magpieUrl, fallback) !== normUrl(next.magpieUrl, fallback))
      return true;
  }
  if (nextProvider === "trial") {
    const fallback = env.RUYI_TRIAL_URL || "https://ruyi-app.pages.dev/api";
    if (normUrl(prev.trialUrl, fallback) !== normUrl(next.trialUrl, fallback))
      return true;
  }
  if (nextProvider === "chatgpt" && (prev.speed || "") !== (next.speed || "")) {
    return true;
  }
  if (nextProvider === "openrouter") {
    const prevAudio =
      prev.routerAudio ?? prevModels.model === defaults.openrouter;
    const nextAudio =
      next.routerAudio ?? nextModels.model === defaults.openrouter;
    if (Boolean(prevAudio) !== Boolean(nextAudio)) return true;
  }

  return false;
}
function shouldStopOnSave(
  prev = {},
  next = {},
  { busy = false, env = process.env } = {},
) {
  if (!busy) return true;
  return connectionRelevantChange(prev, next, env);
}
function credentials(config, env = process.env) {
  return Object.fromEntries(
    Object.keys(slots).map((id) => [
      id,
      {
        saved: Boolean(config[slots[id]]),
        env: env[variables[id]] ? variables[id] : null,
      },
    ]),
  );
}
function readKey(id, config, storage, env = process.env) {
  if (!Object.hasOwn(slots, id)) return null;
  const value = config[slots[id]];
  return (
    env[variables[id]] ||
    (value ? storage.decryptString(Buffer.from(value, "base64")) : "")
  );
}
function saveConfig(config, prefs, storage, env = process.env) {
  const { provider: id, key, remove } = prefs;
  if (!Object.hasOwn(defaults, id)) throw Error("Unknown connection.");
  const opencodePresetId =
    id === "opencode"
      ? prefs.opencodePreset === "custom"
        ? "custom"
        : typeof prefs.opencodePreset === "string" &&
            prefs.opencodePreset.trim()
          ? resolveOpenCodePreset(prefs.opencodePreset).id
          : config.opencodePreset === "custom" &&
              typeof prefs.model === "string" &&
              prefs.model.trim()
            ? "custom"
            : resolveOpenCodePreset(
                config.opencodePreset || DEFAULT_OPENCODE_PRESET,
              ).id
      : null;
  const opencodePreset =
    id === "opencode" && opencodePresetId !== "custom"
      ? resolveOpenCodePreset(opencodePresetId)
      : null;
  const model =
    id === "opencode" &&
    opencodePreset &&
    !(typeof prefs.model === "string" && prefs.model.trim())
      ? opencodePreset.model
      : prefs.model;
  if (
    id === "studio"
      ? !studioId(model)
      : id === "minicpm"
        ? model !== defaults.minicpm
        : typeof model !== "string" ||
          !/^[~@a-zA-Z0-9._:/-]{1,160}$/.test(model)
  )
    throw Error("Choose a model first.");
  if (id === "ollama" && !localModel(model))
    throw Error("Use a locally installed model.");
  if (liveModels[id] && !liveModels[id].includes(model))
    throw Error("Select a supported Gemini Live model.");
  const next = {
    ...config,
    provider: id,
    models: { ...config.models, [id]: model },
    ...(id === "opencode" ? { opencodePreset: opencodePresetId } : {}),
    slow: !!prefs.slow,
    speed:
      id === "chatgpt"
        ? ["priority", "ultrafast"].includes(prefs.speed)
          ? prefs.speed
          : ""
        : config.speed,
    language: languageCode(prefs.language ?? config.language),
    preferences: prefs.preferences.slice(0, 3000),
    onboarded: true,
    autoListen: !!prefs.autoListen,
    ...(typeof prefs.trialUrl === "string"
      ? { trialUrl: prefs.trialUrl.trim().slice(0, 300) }
      : {}),
    ...(typeof prefs.customUrl === "string"
      ? { customUrl: prefs.customUrl.trim().replace(/\/+$/, "").slice(0, 300) }
      : {}),
    ...(typeof prefs.magpieUrl === "string"
      ? { magpieUrl: prefs.magpieUrl.trim().replace(/\/+$/, "").slice(0, 300) }
      : {}),
    ...(typeof prefs.personality === "string"
      ? { personality: prefs.personality.trim().slice(0, 6000) }
      : {}),
    ...(typeof prefs.ttsEnabled === "boolean"
      ? { ttsEnabled: prefs.ttsEnabled }
      : {}),
    ...(typeof prefs.ttsVoice === "string"
      ? { ttsVoice: normalizeTtsVoice(prefs.ttsVoice) }
      : {}),
    ...(prefs.ttsSpeed !== undefined && prefs.ttsSpeed !== null
      ? { ttsSpeed: normalizeTtsSpeed(prefs.ttsSpeed) }
      : {}),
  };
  const effectiveChatModel =
    typeof prefs.chatModel === "string"
      ? prefs.chatModel
      : id === "opencode"
        ? opencodePreset
          ? opencodePreset.chatModel
          : ""
        : undefined;
  const effectiveTaskModel =
    typeof prefs.taskModel === "string"
      ? prefs.taskModel
      : id === "opencode"
        ? opencodePreset
          ? opencodePreset.taskModel
          : ""
        : undefined;
  if (typeof effectiveChatModel === "string") {
    const trimmed = effectiveChatModel.trim();
    const chatModels = { ...(config.chatModels || {}) };
    if (trimmed) {
      if (!isValidModelId(id, trimmed))
        throw Error("Choose a valid chat model.");
      chatModels[id] = trimmed;
    } else {
      delete chatModels[id];
    }
    next.chatModels = chatModels;
  }
  if (typeof effectiveTaskModel === "string") {
    const trimmed = effectiveTaskModel.trim();
    const taskModels = { ...(config.taskModels || {}) };
    if (trimmed) {
      if (!isValidModelId(id, trimmed))
        throw Error("Choose a valid task model.");
      taskModels[id] = trimmed;
    } else {
      delete taskModels[id];
    }
    next.taskModels = taskModels;
  }
  if (id === "magpie" && next.magpieUrl) {
    let validUrl = false;
    try {
      const parsed = new URL(next.magpieUrl);
      validUrl = ["http:", "https:"].includes(parsed.protocol);
    } catch {}
    if (!validUrl) {
      throw Error("Enter a valid Magpie Base URL (http:// or https://).");
    }
  }
  if (id === "custom") {
    let validUrl = false;
    if (next.customUrl) {
      try {
        const parsed = new URL(next.customUrl);
        validUrl = ["http:", "https:"].includes(parsed.protocol);
      } catch {}
    }
    if (!validUrl) {
      throw Error(
        "Enter a valid Custom OpenAI Base URL (http:// or https://).",
      );
    }
  }
  if (slots[id]) {
    const slot = slots[id];
    if (remove) delete next[slot];
    if (key) {
      if (env[variables[id]]) throw Error("The environment key is active.");
      if (id !== "custom") {
        if (id !== "opencode" && key.startsWith("oc_sk_"))
          throw Error("Choose OpenCode Go for this key.");
        if (id !== "vercel" && /^vck[_-]/.test(key))
          throw Error("Choose Vercel AI Gateway for this key.");
        if (id === "vercel" && /^(sk-|AIza|AQ\.|vcp_)/.test(key))
          throw Error("Use a Vercel AI Gateway API key.");
        if (
          (id === "api" || id === "deepseek" || id === "opencode") &&
          key.startsWith("sk-or-")
        )
          throw Error("Choose OpenRouter for this key.");
        if (slot === "routerSecret" && !key.startsWith("sk-or-"))
          throw Error("Use an OpenRouter key beginning with sk-or-.");
        if (id === "gemini" && key.startsWith("sk-"))
          throw Error("Use a Gemini API key from Google AI Studio.");
        if (
          (id === "api" || id === "deepseek" || id === "opencode") &&
          /^(AIza|AQ\.)/.test(key)
        )
          throw Error("Choose Gemini Live · Google for this key.");
      }
      if (
        !storage.isEncryptionAvailable() ||
        (typeof storage.getSelectedStorageBackend === "function" &&
          storage.getSelectedStorageBackend() === "basic_text")
      )
        throw Error(
          "Unlock the system key store or set " + variables[id] + ".",
        );
      next[slot] = storage.encryptString(key).toString("base64");
    }
    if (id !== "custom" && !env[variables[id]] && !next[slot] && !remove)
      throw Error("Enter your " + names[id] + " API key.");
    if (remove && !key) next.autoListen = false;
  }
  if (prefs.removeGeminiKey && id !== "gemini") {
    delete next.geminiSecret;
  }
  const extraGeminiKey =
    typeof prefs.geminiKey === "string" ? prefs.geminiKey.trim() : "";
  if (extraGeminiKey && id !== "gemini") {
    if (env[variables.gemini]) {
      throw Error("The environment key is active.");
    }
    if (extraGeminiKey.startsWith("sk-")) {
      throw Error("Use a Gemini API key from Google AI Studio.");
    }
    if (
      !storage.isEncryptionAvailable() ||
      (typeof storage.getSelectedStorageBackend === "function" &&
        storage.getSelectedStorageBackend() === "basic_text")
    ) {
      throw Error(
        "Unlock the system key store or set " + variables.gemini + ".",
      );
    }
    next.geminiSecret = storage
      .encryptString(extraGeminiKey)
      .toString("base64");
  }
  return next;
}
function codexModels(data) {
  return data
    .filter((m) => m.inputModalities?.includes("image") && !m.hidden)
    .map((m) => ({
      id: m.model,
      audio: m.inputModalities.includes("audio"),
      preferred: !!m.isDefault,
      tiers: (m.serviceTiers || [])
        .filter((t) => ["priority", "ultrafast"].includes(t.id))
        .map((t) => ({ id: t.id, name: t.name })),
    }))
    .sort(
      (a, b) =>
        Number(b.audio) - Number(a.audio) ||
        Number(b.preferred) - Number(a.preferred),
    );
}
function routerModels(data) {
  return data
    .filter(
      (m) =>
        m.architecture?.input_modalities?.includes("image") &&
        m.supported_parameters?.includes("tools") &&
        !m.id.endsWith(":batch"),
    )
    .map((m) => ({
      id: m.id,
      audio: m.architecture.input_modalities.includes("audio"),
    }))
    .sort(
      (a, b) => Number(b.audio) - Number(a.audio) || a.id.localeCompare(b.id),
    );
}
module.exports = {
  availableKey,
  modelSettings,
  resolveModelsForProvider,
  connectionRelevantChange,
  shouldStopOnSave,
  credentials,
  readKey,
  saveConfig,
  codexModels,
  routerModels,
  liveModels,
  defaults,
  DEFAULT_PREFERENCES,
  preferencesText,
};
