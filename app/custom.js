const { randomUUID } = require("node:crypto");
const ChatCompletions = require("./chat-completions");
const { DeepSeek } = require("./deepseek");
const { ready, transcribe } = require("./local-services");
const { version: APP_VERSION } = require("../package.json");

const DEFAULT_CUSTOM_URL = "http://127.0.0.1:3425/v1";

function isOpenCodeUrl(url) {
  if (typeof url !== "string" || !url.trim()) return false;
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    return host === "opencode.ai" || host.endsWith(".opencode.ai");
  } catch {
    return false;
  }
}

function createOpenCodeSessionId() {
  return "ses_" + randomUUID().replace(/-/g, "");
}

function buildOpenCodeHeaders(
  sessionId = createOpenCodeSessionId(),
  version = APP_VERSION,
) {
  const sid =
    typeof sessionId === "string" && sessionId.trim()
      ? sessionId.trim()
      : createOpenCodeSessionId();
  return {
    "User-Agent": "Ruyi/" + (version || APP_VERSION),
    "x-opencode-session": sid.startsWith("ses_") ? sid : "ses_" + sid,
  };
}

function hasModality(list, prefix) {
  return (
    Array.isArray(list) &&
    list.some(
      (item) =>
        typeof item === "string" &&
        (item === prefix || item.startsWith(prefix + "/")),
    )
  );
}

function normalizeCustomUrl(url) {
  if (typeof url !== "string") return "";
  const trimmed = url.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (!["http:", "https:"].includes(parsed.protocol)) return "";
    return parsed.origin + parsed.pathname.replace(/\/+$/, "");
  } catch {
    return "";
  }
}

function customModelsFilter(data) {
  if (!Array.isArray(data)) return [];
  const hasAnyCapabilities = data.some(
    (m) =>
      m &&
      (m.architecture ||
        m.modalities ||
        m.input_modalities ||
        m.capabilities ||
        m.supported_parameters ||
        m.tags ||
        m.vision !== undefined ||
        m.tools !== undefined ||
        m.tool_call !== undefined ||
        m.supports_function_calling !== undefined),
  );

  return data
    .filter((m) => {
      if (!m || typeof m.id !== "string" || !m.id.trim()) return false;
      if (/(?:-|:|\/)batch$/.test(m.id)) return false;
      if (m.status === "deprecated") return false;
      if (m.type && !["chat", "language"].includes(m.type)) return false;
      if (!hasAnyCapabilities) return true;

      const inputModalities =
        m.architecture?.input_modalities ||
        m.modalities?.input ||
        m.input_modalities ||
        m.capabilities?.input_modalities ||
        [];
      const hasImage =
        hasModality(inputModalities, "image") ||
        m.capabilities?.vision === true ||
        m.capabilities?.vision?.supported === true ||
        m.vision === true;

      const supportedParams = m.supported_parameters || [];
      const tags = m.tags || [];
      const hasTools =
        (Array.isArray(supportedParams) && supportedParams.includes("tools")) ||
        (Array.isArray(tags) && tags.includes("tool-use")) ||
        m.capabilities?.tools === true ||
        m.capabilities?.tools?.supported === true ||
        m.tools === true ||
        m.tool_call === true ||
        m.supports_function_calling === true;

      return hasImage && hasTools;
    })
    .map((m) => {
      const inputModalities =
        m.architecture?.input_modalities ||
        m.modalities?.input ||
        m.input_modalities ||
        m.capabilities?.input_modalities ||
        [];
      return {
        id: m.id,
        audio: hasModality(inputModalities, "audio"),
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function fetchCustomModels(baseUrl, apiKey = "", request = fetch) {
  const normalized = normalizeCustomUrl(baseUrl);
  if (!normalized) {
    throw Error("Enter a valid http:// or https:// base URL.");
  }
  const headers = {};
  if (apiKey) headers.Authorization = "Bearer " + apiKey;
  if (isOpenCodeUrl(normalized)) {
    headers["User-Agent"] = "Ruyi/" + APP_VERSION;
  }
  const response = await request(normalized + "/models", {
    headers,
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) {
    throw Error(`Custom endpoint returned ${response.status} for /models.`);
  }
  const json = await response.json();
  return customModelsFilter(json?.data);
}

class CustomOpenAI extends ChatCompletions {
  static label = "Custom OpenAI";
  static extraInstructions = DeepSeek.extraInstructions;
  static retryValidation = true;
  static rate = 16000;

  constructor(key, callbacks, request = fetch) {
    super(key || "", callbacks, request);
    const base = normalizeCustomUrl(callbacks.customUrl);
    if (!base) {
      throw Error("Set a valid Custom OpenAI Base URL in Settings first.");
    }
    this.endpoint = base + "/chat/completions";
    if (isOpenCodeUrl(base)) {
      this.sessionId = createOpenCodeSessionId();
      this.extraHeaders = buildOpenCodeHeaders(this.sessionId);
    }
    this.speech.pauseBlocks = 13;
  }

  voiceReady() {
    return ready("whisper", this.request);
  }
  transcribe(audio, signal) {
    return transcribe(audio, this.request, signal, this.language);
  }
}

module.exports = {
  CustomOpenAI,
  DEFAULT_CUSTOM_URL,
  buildOpenCodeHeaders,
  customModelsFilter,
  fetchCustomModels,
  isOpenCodeUrl,
  normalizeCustomUrl,
};
