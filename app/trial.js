const { randomUUID } = require("node:crypto");
const { DeepSeek } = require("./deepseek");

const TRIAL_DURATION_MS = 10 * 60 * 1000;
const DEFAULT_TRIAL_URL = (
  process.env.RUYI_TRIAL_URL || "https://ruyi-app.pages.dev/api"
).replace(/\/+$/, "");

function formatRemaining(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function normalizeTrialUrl(url) {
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

function trialStatus(config = {}, now = Date.now(), env = process.env) {
  const endpoint =
    normalizeTrialUrl(config.trialUrl) ||
    normalizeTrialUrl(env.RUYI_TRIAL_URL) ||
    DEFAULT_TRIAL_URL;
  const startedAt = Number(config.trialStartedAt) || 0;
  const elapsed = startedAt ? Math.max(0, now - startedAt) : 0;
  const remainingMs = startedAt
    ? Math.max(0, TRIAL_DURATION_MS - elapsed)
    : TRIAL_DURATION_MS;
  return {
    started: Boolean(startedAt),
    startedAt,
    expired: Boolean(startedAt) && remainingMs <= 0,
    remainingMs,
    totalMs: TRIAL_DURATION_MS,
    formatted: formatRemaining(remainingMs),
    deviceId: config.trialDeviceId || "",
    endpoint,
    configured: Boolean(endpoint),
  };
}

function ensureTrial(config = {}, now = Date.now(), env = process.env) {
  let changed = false;
  const next = { ...config };
  if (!next.trialDeviceId) {
    next.trialDeviceId = randomUUID();
    changed = true;
  }
  if (!next.trialStartedAt) {
    next.trialStartedAt = now;
    changed = true;
  }
  return {
    config: next,
    changed,
    status: trialStatus(next, now, env),
  };
}

class TrialDeepSeek extends DeepSeek {
  static label = "Ruyi Trial · DeepSeek";
  static transcribeStatus = "Transcribing with Ruyi Trial…";

  constructor(_, callbacks, request = fetch) {
    const endpoint = normalizeTrialUrl(callbacks.trialEndpoint);
    const deviceId = callbacks.trialDeviceId || "";
    let trialToken = callbacks.trialToken || "";
    const wrappedRequest = async (url, init = {}) => {
      if (callbacks.getTrialRemaining && callbacks.getTrialRemaining() <= 0) {
        callbacks.onTrialExpired?.();
        throw Error(
          "Your 10-minute DeepSeek free trial has ended. Add your own API key or connect ChatGPT Codex in Settings.",
        );
      }
      if (!endpoint) {
        throw Error(
          "Free trial relay is not configured yet. Deploy trial-worker/ on Cloudflare Workers or enter your own DeepSeek API key in Settings.",
        );
      }
      const target = url.startsWith("https://api.deepseek.com")
        ? endpoint +
          url
            .slice("https://api.deepseek.com".length)
            .replace(/^\/chat\/completions$/, "/v1/chat/completions")
        : url;
      const headers = { ...(init.headers || {}) };
      delete headers.Authorization;
      headers["X-Ruyi-Device"] = deviceId;
      if (trialToken) headers["X-Ruyi-Trial-Token"] = trialToken;
      const res = await request(target, { ...init, headers });
      const nextToken = res.headers?.get?.("X-Ruyi-Trial-Token");
      if (nextToken && nextToken !== trialToken) {
        trialToken = nextToken;
        callbacks.onTrialToken?.(nextToken);
      }
      if (res.status === 403) {
        callbacks.onTrialExpired?.();
        throw Error(
          "Your 10-minute DeepSeek free trial has ended. Switch to your own DeepSeek API key or ChatGPT Codex in Settings.",
        );
      }
      if (res.status === 503) {
        throw Error(
          "Free trial relay is online but waiting for DEEPSEEK_API_KEY secret on Cloudflare. Or enter your own API key in Settings.",
        );
      }
      return res;
    };
    super("ruyi-trial", callbacks, wrappedRequest);
    this.trialEndpoint = endpoint;
    this.trialDeviceId = deviceId;
  }

  async voiceReady() {
    if (this.getTrialRemaining && this.getTrialRemaining() <= 0) {
      this.onTrialExpired?.();
      throw Error(
        "Your 10-minute DeepSeek free trial has ended. Switch to your own API key in Settings.",
      );
    }
    if (!this.trialEndpoint) {
      throw Error(
        "Free trial relay is not configured yet. Deploy trial-worker/ or switch to your own DeepSeek API key in Settings.",
      );
    }
  }
}

module.exports = {
  TRIAL_DURATION_MS,
  formatRemaining,
  normalizeTrialUrl,
  trialStatus,
  ensureTrial,
  TrialDeepSeek,
};
