const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const ChatCompletions = require("./chat-completions");
const { fetchCustomModels, normalizeCustomUrl } = require("./custom");
const {
  DeepSeek,
  classifyBusySpeechWithModel,
  transcribeWithDeepSeek,
  synthesizeWithDeepSeek,
} = require("./deepseek");

const DEFAULT_MAGPIE_URL = (
  process.env.MAGPIE_BASE_URL || "http://127.0.0.1:3425/v1"
).replace(/\/+$/, "");

function defaultMagpieProvidersPath(env = process.env) {
  if (env.MAGPIE_PROVIDERS_FILE) return env.MAGPIE_PROVIDERS_FILE;
  return path.join(os.homedir(), ".config", "magpie", "providers.json");
}

function readMagpieDeepSeekKey(providersFile = defaultMagpieProvidersPath()) {
  try {
    if (!providersFile || !fs.existsSync(providersFile)) return "";
    const parsed = JSON.parse(fs.readFileSync(providersFile, "utf8"));
    const providers = Array.isArray(parsed?.providers) ? parsed.providers : [];
    const entry = providers.find(
      (p) =>
        p &&
        p.id === "deepseek" &&
        typeof p.key === "string" &&
        p.key.trim().length > 0,
    );
    return entry ? entry.key.trim() : "";
  } catch {
    return "";
  }
}

function resolveMagpieVoiceKey({
  ruyiDeepSeekKey = "",
  providersFile = defaultMagpieProvidersPath(),
  env = process.env,
} = {}) {
  if (typeof ruyiDeepSeekKey === "string" && ruyiDeepSeekKey.trim()) {
    return ruyiDeepSeekKey.trim();
  }
  if (typeof env.DEEPSEEK_API_KEY === "string" && env.DEEPSEEK_API_KEY.trim()) {
    return env.DEEPSEEK_API_KEY.trim();
  }
  return readMagpieDeepSeekKey(providersFile);
}

function isConnectionError(err) {
  const code = err?.code || err?.cause?.code || "";
  if (
    ["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EHOSTUNREACH"].includes(code)
  ) {
    return true;
  }
  return /fetch failed|ECONNREFUSED|connect ECONNREFUSED/i.test(
    err?.message || "",
  );
}

function magpieNotRunningError(baseUrl) {
  return Error(
    `Magpie gateway is not running at ${baseUrl}. Start Magpie first, then try again.`,
  );
}

async function fetchMagpieModels(
  baseUrl = DEFAULT_MAGPIE_URL,
  request = fetch,
) {
  const normalized = normalizeCustomUrl(baseUrl) || DEFAULT_MAGPIE_URL;
  try {
    return await fetchCustomModels(normalized, "", request);
  } catch (err) {
    if (isConnectionError(err)) throw magpieNotRunningError(normalized);
    throw err;
  }
}

class Magpie extends ChatCompletions {
  static label = "Magpie";
  static extraInstructions = DeepSeek.extraInstructions;
  static retryValidation = true;
  static guardBusySpeech = true;
  static draftShortcutMs = DeepSeek.draftShortcutMs;
  static draftSilenceMs = DeepSeek.draftSilenceMs;
  static draftIncompleteMs = DeepSeek.draftIncompleteMs;
  static rate = 16000;

  constructor(_, callbacks, request = fetch) {
    const base = normalizeCustomUrl(callbacks.magpieUrl) || DEFAULT_MAGPIE_URL;
    const wrappedRequest = async (url, init) => {
      try {
        return await request(url, init);
      } catch (err) {
        if (url.startsWith(base) && isConnectionError(err)) {
          throw magpieNotRunningError(base);
        }
        throw err;
      }
    };
    super("", callbacks, wrappedRequest);
    this.endpoint = base + "/chat/completions";
    this.magpieUrl = base;
    this.speech.pauseBlocks = 32;
    this.lastSpokenReply = "";
    this.lastSpokenAt = 0;
  }

  getVoiceKey() {
    return resolveMagpieVoiceKey({
      ruyiDeepSeekKey:
        typeof this.getDeepSeekKey === "function"
          ? this.getDeepSeekKey()
          : this.deepseekKey || "",
      providersFile: this.magpieProvidersFile || defaultMagpieProvidersPath(),
    });
  }

  normalizeSteps(steps) {
    return DeepSeek.prototype.normalizeSteps.call(this, steps);
  }
  isEchoOfReply(text) {
    return DeepSeek.prototype.isEchoOfReply.call(this, text);
  }
  draftWaitMs(combined) {
    return DeepSeek.prototype.draftWaitMs.call(this, combined);
  }
  parseDraftSegment(heard, hasDraft) {
    return DeepSeek.prototype.parseDraftSegment.call(this, heard, hasDraft);
  }
  async classifyBusySpeech(heard, goal, signal) {
    return classifyBusySpeechWithModel({
      request: this.request,
      endpoint: this.endpoint,
      key: "",
      geminiKey: this.getGeminiKey?.() || "",
      model: this.model,
      heard,
      goal,
      signal,
    });
  }

  async voiceReady() {
    if (!this.getVoiceKey()) {
      throw Error(
        "No DeepSeek API key found for Magpie voice. Configure a DeepSeek key in Magpie (~/.config/magpie/providers.json), set DEEPSEEK_API_KEY, or save a DeepSeek key in Ruyi Settings.",
      );
    }
  }

  async transcribe(wav, signal) {
    const key = this.getVoiceKey();
    if (!key) {
      throw Error(
        "No DeepSeek API key found for Magpie voice. Configure a DeepSeek key in Magpie or Ruyi Settings.",
      );
    }
    return transcribeWithDeepSeek(this.request, key, wav, signal);
  }

  async synthesize(text, signal) {
    const key = this.getVoiceKey();
    if (!key || !this.play || !text?.trim()) return;
    this.lastSpokenReply = text;
    this.lastSpokenAt = Date.now();
    return synthesizeWithDeepSeek(this.request, key, text, signal, this.play);
  }
}

module.exports = {
  Magpie,
  DEFAULT_MAGPIE_URL,
  defaultMagpieProvidersPath,
  fetchMagpieModels,
  readMagpieDeepSeekKey,
  resolveMagpieVoiceKey,
};
