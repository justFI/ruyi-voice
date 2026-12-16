const ChatCompletions = require("./chat-completions");
const { DeepSeek } = require("./deepseek");
const { ready, transcribe } = require("./local-services");

const DEFAULT_CUSTOM_URL = "http://127.0.0.1:3425/v1";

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
        m.tools !== undefined),
  );

  return data
    .filter((m) => {
      if (!m || typeof m.id !== "string" || !m.id.trim()) return false;
      if (/(?:-|:|\/)batch$/.test(m.id)) return false;
      if (!hasAnyCapabilities) return true;

      const inputModalities =
        m.architecture?.input_modalities ||
        m.modalities?.input ||
        m.input_modalities ||
        m.capabilities?.input_modalities ||
        [];
      const hasImage =
        (Array.isArray(inputModalities) && inputModalities.includes("image")) ||
        m.capabilities?.vision === true ||
        m.vision === true;

      const supportedParams = m.supported_parameters || [];
      const tags = m.tags || [];
      const hasTools =
        (Array.isArray(supportedParams) && supportedParams.includes("tools")) ||
        (Array.isArray(tags) && tags.includes("tool-use")) ||
        m.capabilities?.tools === true ||
        m.tools === true ||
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
        audio:
          Array.isArray(inputModalities) && inputModalities.includes("audio"),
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
  customModelsFilter,
  fetchCustomModels,
  normalizeCustomUrl,
};
