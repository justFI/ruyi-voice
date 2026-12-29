const { randomUUID } = require("node:crypto");
const ChatCompletions = require("./chat-completions");
const { buildOpenCodeHeaders, isOpenCodeUrl } = require("./custom");
const {
  DeepSeek,
  classifyBusySpeechWithModel,
  transcribeWithDeepSeek,
} = require("./deepseek");
const { ready, transcribe } = require("./local-services");
const { resolveMagpieVoiceKey } = require("./magpie");
const { version: APP_VERSION } = require("../package.json");

const OPENCODE_GO_BASE_URL = "https://opencode.ai/inference/go/openai/v1";
const OPENCODE_GO_MODELS_URL = "https://opencode.ai/inference/go/v1/models";
const OPENCODE_GO_CONSOLE_URL = "https://opencode.ai/console";
const OPENCODE_GO_FALLBACK_MODEL = "mimo-v2.6-flash";
const OPENCODE_GO_AUDIO_MODEL = "mimo-v2.6-flash";
const DEFAULT_OPENCODE_PRESET = "balanced";

const REGION_GATED_MODELS = new Set([
  "deepseek-v4.1-flash",
  "deepseek-v4.1-flash-fast",
  "longcat-2.5",
]);
const REASONING_EFFORT_MODELS = new Set([
  "deepseek-v4.1-flash",
  "deepseek-v4.1-flash-fast",
]);
const SILENCE_TRANSCRIPT_PATTERN =
  /^(?:[\s\p{P}…·~]+|\d{1,2}:\d{2}(?::\d{2})?|\[?(?:silence|silent|no\s*speech|inaudible|blank[_\s]?audio|music|noise)\]?|\(?(?:silence|silent|no\s*speech|inaudible|静音|无语音|无人声|空白|噪音)\)?)$/iu;

const RECOMMENDED_BADGE_MODELS = new Set([
  "deepseek-v4.1-flash",
  "mimo-v2.6-flash",
]);

const OPENCODE_GO_PRESETS = [
  {
    id: "balanced",
    name: "均衡主力（推荐）",
    summary:
      "桌面操控 DeepSeek V4.1 Flash（$100/月）+ 聊天 MiMo-V2.6-Flash（$60/月），遇区域限制自动回退",
    model: "deepseek-v4.1-flash",
    taskModel: "deepseek-v4.1-flash",
    chatModel: "mimo-v2.6-flash",
  },
  {
    id: "allround",
    name: "免区限极速全能",
    summary:
      "统一使用 MiMo-V2.6-Flash（$60/月、无高峰翻倍、原生支持图片与语音）",
    model: "mimo-v2.6-flash",
    taskModel: "mimo-v2.6-flash",
    chatModel: "mimo-v2.6-flash",
  },
  {
    id: "stable-zh",
    name: "稳健中文视觉",
    summary:
      "统一使用 GLM-5.3-Flash（$60/月、原生多模态中文界面识别稳、无高峰翻倍）",
    model: "glm-5.3-flash",
    taskModel: "glm-5.3-flash",
    chatModel: "glm-5.3-flash",
  },
  {
    id: "precision",
    name: "界面精准定位",
    summary:
      "桌面操控 Qwen3.8 Flash（$30/月、小按钮定位准）+ 聊天 MiMo-V2.6-Flash（$60/月）",
    model: "qwen3.8-flash",
    taskModel: "qwen3.8-flash",
    chatModel: "mimo-v2.6-flash",
  },
  {
    id: "flagship",
    name: "复杂任务旗舰",
    summary:
      "桌面操控 Kimi K3.1 Pro（$60/月最强旗舰）+ 聊天 MiMo-V2.6-Flash（$60/月）",
    model: "kimi-k3.1-pro",
    taskModel: "kimi-k3.1-pro",
    chatModel: "mimo-v2.6-flash",
  },
];

const RECOMMENDED_MODEL_ORDER = [
  "deepseek-v4.1-flash",
  "mimo-v2.6-flash",
  "glm-5.3-flash",
  "qwen3.8-flash",
  "hy4-flash",
  "kimi-k3.1-pro",
  "claude-haiku-5-5",
  "gpt-6-luna",
  "deepseek-v4.1-flash-fast",
  "minimax-m3.1-flash",
  "kimi-k3.2-flash",
  "mimo-v2.6-pro",
];

function formatOpenCodeModelLabel(id, monthlyLimit) {
  let label = id;
  if (typeof monthlyLimit === "number" && Number.isFinite(monthlyLimit)) {
    label += ` · $${monthlyLimit}/月`;
  }
  if (RECOMMENDED_BADGE_MODELS.has(id)) {
    label += " · 推荐";
  }
  return label;
}

const DEFAULT_OPENCODE_GO_MODELS = [
  {
    id: "deepseek-v4.1-flash",
    name: "DeepSeek V4.1 Flash",
    audio: false,
    monthlyLimit: 100,
  },
  {
    id: "mimo-v2.6-flash",
    name: "MiMo-V2.6-Flash",
    audio: true,
    monthlyLimit: 60,
  },
  {
    id: "glm-5.3-flash",
    name: "GLM-5.3-Flash",
    audio: false,
    monthlyLimit: 60,
  },
  {
    id: "qwen3.8-flash",
    name: "Qwen3.8 Flash",
    audio: false,
    monthlyLimit: 30,
  },
  {
    id: "hy4-flash",
    name: "HY4 Flash",
    audio: false,
    monthlyLimit: 60,
  },
  {
    id: "kimi-k3.1-pro",
    name: "Kimi K3.1 Pro",
    audio: false,
    monthlyLimit: 60,
  },
  {
    id: "claude-haiku-5-5",
    name: "Claude Haiku 5.5",
    audio: false,
    monthlyLimit: 30,
  },
  {
    id: "gpt-6-luna",
    name: "GPT-6 Luna",
    audio: false,
    monthlyLimit: 30,
  },
  {
    id: "deepseek-v4.1-flash-fast",
    name: "DeepSeek V4.1 Flash Fast",
    audio: false,
    monthlyLimit: 100,
  },
  {
    id: "minimax-m3.1-flash",
    name: "MiniMax M3.1 Flash",
    audio: false,
    monthlyLimit: 60,
  },
  {
    id: "kimi-k3.2-flash",
    name: "Kimi K3.2 Flash",
    audio: false,
    monthlyLimit: 60,
  },
  {
    id: "mimo-v2.6-pro",
    name: "MiMo-V2.6-Pro",
    audio: true,
    monthlyLimit: 30,
  },
].map((m) => ({
  ...m,
  label: formatOpenCodeModelLabel(m.id, m.monthlyLimit),
}));

function resolveOpenCodePreset(id) {
  return (
    OPENCODE_GO_PRESETS.find((p) => p.id === id) ||
    OPENCODE_GO_PRESETS.find((p) => p.id === DEFAULT_OPENCODE_PRESET) ||
    OPENCODE_GO_PRESETS[0]
  );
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

function opencodeGoModelsFilter(data) {
  if (!Array.isArray(data)) return [];
  const orderIndex = new Map(
    RECOMMENDED_MODEL_ORDER.map((id, index) => [id, index]),
  );

  return data
    .filter((m) => {
      if (!m || typeof m.id !== "string" || !m.id.trim()) return false;
      if (m.status === "deprecated") return false;
      if (m.type && m.type !== "chat") return false;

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
        m.tools?.supported === true ||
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
      const monthlyLimit =
        typeof m.go?.monthly_usage?.go === "number"
          ? m.go.monthly_usage.go
          : null;
      return {
        id: m.id,
        name: m.name || m.id,
        audio: hasModality(inputModalities, "audio"),
        monthlyLimit,
        featured: Boolean(m.go?.featured),
        label: formatOpenCodeModelLabel(m.id, monthlyLimit),
      };
    })
    .sort((a, b) => {
      const rankA = orderIndex.has(a.id)
        ? orderIndex.get(a.id)
        : Number.MAX_SAFE_INTEGER;
      const rankB = orderIndex.has(b.id)
        ? orderIndex.get(b.id)
        : Number.MAX_SAFE_INTEGER;
      if (rankA !== rankB) return rankA - rankB;
      const limitDiff = (b.monthlyLimit || 0) - (a.monthlyLimit || 0);
      if (limitDiff !== 0) return limitDiff;
      return a.id.localeCompare(b.id);
    });
}

async function fetchOpenCodeGoModels(request = fetch) {
  const response = await request(OPENCODE_GO_MODELS_URL, {
    headers: {
      "User-Agent": "Ruyi/" + APP_VERSION,
    },
    signal: AbortSignal.timeout(8000),
    redirect: "error",
  });
  if (!response.ok) {
    throw Error(`OpenCode Go returned ${response.status} for /models.`);
  }
  const json = await response.json();
  const filtered = opencodeGoModelsFilter(json?.data);
  return filtered.length
    ? filtered
    : DEFAULT_OPENCODE_GO_MODELS.map((m) => ({ ...m }));
}

async function transcribeWithOpenCodeAudio(
  request,
  key,
  wavDataUrl,
  signal,
  headers = {},
  language = "zh",
) {
  const base64 =
    typeof wavDataUrl === "string" && wavDataUrl.includes(",")
      ? wavDataUrl.split(",")[1]
      : wavDataUrl;
  const timeoutSignal = AbortSignal.timeout(30000);
  const combinedSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;
  const langHint =
    typeof language === "string" && language.toLowerCase().startsWith("en")
      ? "English"
      : "Mandarin Chinese (or mixed Chinese/English)";

  const res = await request(OPENCODE_GO_BASE_URL + "/chat/completions", {
    method: "POST",
    redirect: "error",
    signal: combinedSignal,
    headers: {
      ...headers,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: OPENCODE_GO_AUDIO_MODEL,
      temperature: 0,
      max_tokens: 1024,
      messages: [
        {
          role: "system",
          content: `You are a strict speech-to-text transcriber. Expected language: ${langHint}. Transcribe ONLY clearly audible human speech verbatim. Output ONLY the spoken words with no timestamps (never output 00:00), no quotes, no commentary, and no guessed filler words. If there is no clear speech, output an empty string.`,
        },
        {
          role: "user",
          content: [
            { type: "text", text: "Transcribe the spoken words verbatim." },
            {
              type: "input_audio",
              input_audio: {
                format: "wav",
                data: base64,
              },
            },
          ],
        },
      ],
    }),
  });
  if (!res.ok) {
    let detail = "";
    try {
      const errText = await res.text();
      if (errText) {
        try {
          const parsed = JSON.parse(errText);
          detail = parsed?.error?.message || parsed?.message || errText;
        } catch {
          detail = errText;
        }
      }
    } catch {}
    const baseMsg =
      {
        401: "Check your OpenCode Go API key.",
        402: "OpenCode Go needs more credits.",
        429: "OpenCode Go rate limit reached. Try again shortly.",
      }[res.status] ||
      "OpenCode Go speech recognition failed (" + res.status + ").";
    const err = Error(
      detail && res.status !== 401 && res.status !== 402 && res.status !== 429
        ? `${baseMsg} ${String(detail).slice(0, 120)}`
        : baseMsg,
    );
    err.status = res.status;
    throw err;
  }
  const msgContent = (await res.json()).choices?.[0]?.message?.content;
  const text =
    typeof msgContent === "string"
      ? msgContent
      : Array.isArray(msgContent)
        ? msgContent
            .map((p) => (typeof p === "string" ? p : p?.text || ""))
            .join("")
        : null;
  if (typeof text !== "string") {
    throw Error("Missing transcript from OpenCode Go.");
  }
  const cleaned = text
    .trim()
    .replace(/[.!?。！？]+$/u, "")
    .trim();
  if (!cleaned || SILENCE_TRANSCRIPT_PATTERN.test(cleaned)) return "";
  return cleaned;
}

const ENTITLEMENT_ERROR_PATTERN = /EntitlementError|subscription\s+required/i;
const REGION_RESTRICTION_PATTERN =
  /region|privacy|restricted|global|not allowed|not enabled/i;

class OpenCodeGo extends ChatCompletions {
  static label = "OpenCode Go";
  static endpoint = OPENCODE_GO_BASE_URL + "/chat/completions";
  static extraInstructions = DeepSeek.extraInstructions;
  static retryValidation = true;
  static guardBusySpeech = true;
  static draftShortcutMs = DeepSeek.draftShortcutMs;
  static draftSilenceMs = DeepSeek.draftSilenceMs;
  static draftIncompleteMs = DeepSeek.draftIncompleteMs;
  static rate = 16000;

  constructor(key, callbacks = {}, request = fetch) {
    const sessionId = "ses_" + randomUUID().replace(/-/g, "");
    const opencodeHeaders = buildOpenCodeHeaders(sessionId);
    let self = null;

    const wrappedRequest = async (url, init = {}) => {
      if (typeof url !== "string" || !isOpenCodeUrl(url)) {
        return request(url, init);
      }

      const nextInit = {
        ...init,
        headers: {
          ...opencodeHeaders,
          ...(init.headers || {}),
        },
      };

      const res = await request(url, nextInit);

      if (
        (res.status === 400 || res.status === 403) &&
        url.endsWith("/chat/completions") &&
        (!nextInit.method || nextInit.method.toUpperCase() === "POST")
      ) {
        const errText = await res
          .clone()
          .text()
          .catch(() => "");

        if (res.status === 403 && ENTITLEMENT_ERROR_PATTERN.test(errText)) {
          throw Error(
            "OpenCode Go subscription required. Check your Go plan at opencode.ai/console.",
          );
        }

        if (
          typeof nextInit.body === "string" &&
          !ENTITLEMENT_ERROR_PATTERN.test(errText) &&
          REGION_RESTRICTION_PATTERN.test(errText)
        ) {
          let parsedBody = null;
          try {
            parsedBody = JSON.parse(nextInit.body);
          } catch {
            parsedBody = null;
          }
          if (parsedBody && REGION_GATED_MODELS.has(parsedBody.model)) {
            if (self) {
              self.regionFallbackActive = true;
              self.trace?.(
                "已自动切换至 MiMo-V2.6-Flash（如需 DeepSeek V4.1 Flash，请在 OpenCode 隐私设置开启 Global 区域）",
              );
            }
            const retryInit = {
              ...nextInit,
              body: JSON.stringify({
                ...parsedBody,
                model: OPENCODE_GO_FALLBACK_MODEL,
              }),
            };
            return request(url, retryInit);
          }
        }
      }

      return res;
    };

    super(key || "", callbacks, wrappedRequest);
    self = this;
    this.sessionId = sessionId;
    this.extraHeaders = opencodeHeaders;
    this.regionFallbackActive = false;
    this.opencodeAudioDisabled = false;
    this.deepseekAsrDisabled = false;
    this.whisperCache = { checkedAt: 0, ok: false };
    this.speech.pauseBlocks = 32;
  }

  selectModel(intent) {
    const selected = super.selectModel(intent);
    if (this.regionFallbackActive && REGION_GATED_MODELS.has(selected)) {
      return OPENCODE_GO_FALLBACK_MODEL;
    }
    return selected;
  }

  options(intent) {
    const active = this.selectModel(intent);
    if (REASONING_EFFORT_MODELS.has(active)) {
      return {
        reasoning_effort: this.thinkingLevel === "high" ? "high" : "low",
      };
    }
    return {};
  }

  normalizeSteps(steps) {
    return DeepSeek.prototype.normalizeSteps.call(this, steps);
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
      endpoint: OpenCodeGo.endpoint,
      key: this.key,
      geminiKey: this.getGeminiKey?.() || "",
      model: this.selectModel("chat") || OPENCODE_GO_FALLBACK_MODEL,
      heard,
      goal,
      signal,
    });
  }

  async voiceReady() {
    if (!this.key) {
      throw Error("Add your OpenCode Go API key in Settings.");
    }
  }

  async transcribe(wav, signal) {
    const now = Date.now();
    let whisperReady = this.whisperCache.ok;
    if (now - this.whisperCache.checkedAt > 15000) {
      whisperReady = await ready(
        "whisper",
        this.request,
        signal
          ? AbortSignal.any([signal, AbortSignal.timeout(500)])
          : AbortSignal.timeout(500),
      ).then(
        () => true,
        () => false,
      );
      this.whisperCache = { checkedAt: now, ok: whisperReady };
    }
    if (whisperReady) {
      try {
        return await transcribe(wav, this.request, signal, this.language);
      } catch (err) {
        if (signal?.aborted) throw err;
        this.whisperCache = { checkedAt: Date.now(), ok: false };
      }
    }

    const errors = [];
    const deepseekKey = this.deepseekAsrDisabled
      ? ""
      : resolveMagpieVoiceKey({
          ruyiDeepSeekKey:
            typeof this.getDeepSeekKey === "function"
              ? this.getDeepSeekKey()
              : this.deepseekKey || "",
          ...(this.magpieProvidersFile !== undefined
            ? { providersFile: this.magpieProvidersFile }
            : {}),
          ...(this.voiceEnv !== undefined ? { env: this.voiceEnv } : {}),
        });
    if (deepseekKey) {
      try {
        return await transcribeWithDeepSeek(
          this.request,
          deepseekKey,
          wav,
          signal,
        );
      } catch (err) {
        if (signal?.aborted) throw err;
        errors.push(err?.message || "DeepSeek 语音识别失败");
        if (/401|402|403|API key|credits/i.test(err?.message || "")) {
          this.deepseekAsrDisabled = true;
        }
      }
    }

    if (!this.opencodeAudioDisabled) {
      try {
        const heard = await transcribeWithOpenCodeAudio(
          this.request,
          this.key,
          wav,
          signal,
          this.requestHeaders(),
          this.language,
        );
        if (errors.length && this.deepseekAsrDisabled) {
          this.trace?.("ℹ️ 已自动切换至 OpenCode Go 内置语音识别");
        }
        return heard;
      } catch (err) {
        if (signal?.aborted) throw err;
        errors.push(err?.message || "OpenCode 语音识别失败");
        if ([400, 404, 422].includes(err?.status)) {
          this.opencodeAudioDisabled = true;
        }
      }
    }

    throw Error(errors[0] || "语音识别不可用，请检查网络或 API Key。");
  }
}

module.exports = {
  OpenCodeGo,
  OPENCODE_GO_BASE_URL,
  OPENCODE_GO_MODELS_URL,
  OPENCODE_GO_CONSOLE_URL,
  OPENCODE_GO_FALLBACK_MODEL,
  OPENCODE_GO_AUDIO_MODEL,
  DEFAULT_OPENCODE_PRESET,
  REGION_GATED_MODELS,
  OPENCODE_GO_PRESETS,
  RECOMMENDED_MODEL_ORDER,
  DEFAULT_OPENCODE_GO_MODELS,
  resolveOpenCodePreset,
  opencodeGoModelsFilter,
  fetchOpenCodeGoModels,
  transcribeWithOpenCodeAudio,
};
