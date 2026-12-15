// Cloudflare Worker: Ruyi (如意) 10-Minute Free DeepSeek Trial Relay
// Keeps DEEPSEEK_API_KEY securely on the server side while granting each
// device a strict 10-minute trial of DeepSeek Flash vision + ASR + TTS.

const TRIAL_SECONDS = 600; // 10 minutes
const DEEPSEEK_BASE = "https://api.deepseek.com";
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...extraHeaders,
    },
  });
}

async function checkTrialQuota(request, env) {
  const deviceId = (request.headers.get("X-Ruyi-Device") || "").trim();
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(deviceId)) {
    return { ok: false, status: 400, error: "Invalid device ID." };
  }
  const now = Math.floor(Date.now() / 1000);
  const key = "device:" + deviceId;
  const existing = await env.TRIAL_KV.get(key);
  let startedAt = existing ? Number(existing) : 0;

  if (!startedAt) {
    // Soft IP rate-limit to prevent trivial device-ID resets from the same IP.
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipKey = "ip:" + ip;
    const ipCount = Number((await env.TRIAL_KV.get(ipKey)) || 0);
    if (ipCount >= 3) {
      return {
        ok: false,
        status: 403,
        error: "Trial limit reached for this network. Please use your own API key.",
      };
    }
    startedAt = now;
    await env.TRIAL_KV.put(key, String(startedAt), {
      expirationTtl: 60 * 60 * 24 * 30,
    });
    await env.TRIAL_KV.put(ipKey, String(ipCount + 1), {
      expirationTtl: 60 * 60 * 24 * 7,
    });
  }

  const remaining = Math.max(0, TRIAL_SECONDS - (now - startedAt));
  if (remaining <= 0) {
    return {
      ok: false,
      status: 403,
      error: "trial_expired",
      remaining: 0,
    };
  }
  return { ok: true, remaining };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json({
        ok: true,
        service: "ruyi-trial",
        durationSeconds: TRIAL_SECONDS,
      });
    }

    if (request.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    if (!env.DEEPSEEK_API_KEY) {
      return json({ error: "Server missing DEEPSEEK_API_KEY secret" }, 500);
    }

    const quota = await checkTrialQuota(request, env);
    if (!quota.ok) {
      return json(
        { error: quota.error },
        quota.status,
        { "X-Ruyi-Trial-Remaining": String(quota.remaining ?? 0) },
      );
    }

    const commonHeaders = {
      "X-Ruyi-Trial-Remaining": String(quota.remaining),
    };

    if (url.pathname === "/v1/chat/completions") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "Invalid JSON body" }, 400);
      }
      // Lock trial to deepseek-flash and cap output tokens for cost safety.
      const safeBody = {
        ...body,
        model: "deepseek-flash",
        max_tokens: Math.min(Number(body.max_tokens) || 1024, 2048),
      };
      const upstream = await fetch(DEEPSEEK_BASE + "/chat/completions", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + env.DEEPSEEK_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(safeBody),
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "Content-Type":
            upstream.headers.get("Content-Type") || "application/json",
          ...commonHeaders,
        },
      });
    }

    if (url.pathname === "/v1/tools/asr") {
      const length = Number(request.headers.get("Content-Length") || 0);
      if (length > MAX_AUDIO_BYTES) {
        return json({ error: "Audio file too large" }, 413);
      }
      const upstream = await fetch(DEEPSEEK_BASE + "/v1/tools/asr", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + env.DEEPSEEK_API_KEY,
          "Content-Type": request.headers.get("Content-Type") || "",
        },
        body: request.body,
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "Content-Type":
            upstream.headers.get("Content-Type") || "application/json",
          ...commonHeaders,
        },
      });
    }

    if (url.pathname === "/v1/tools/tts") {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: "Invalid JSON body" }, 400);
      }
      const safeBody = {
        text: String(body.text || "").slice(0, 1000),
        voice_id: body.voice_id === "tide" ? "tide" : "stella",
        format: "wav",
        filter_markdown: true,
      };
      const upstream = await fetch(DEEPSEEK_BASE + "/v1/tools/tts", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + env.DEEPSEEK_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(safeBody),
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: {
          "Content-Type": upstream.headers.get("Content-Type") || "audio/wav",
          ...commonHeaders,
        },
      });
    }

    return json({ error: "Not found" }, 404);
  },
};
