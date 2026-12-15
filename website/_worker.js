// Cloudflare Pages Advanced Mode Worker:
// - Serves /api/* as the Ruyi (如意) 10-Minute Free DeepSeek Trial Relay
// - Serves all other paths from static website assets (env.ASSETS)

const TRIAL_SECONDS = 600; // 10 minutes
const DEEPSEEK_BASE = "https://api.deepseek.com";
const MAX_AUDIO_BYTES = 8 * 1024 * 1024;
const encoder = new TextEncoder();

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...extraHeaders,
    },
  });
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function signPayload(payload, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode("ruyi-trial-v1:" + secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return toHex(sig).slice(0, 32);
}

async function issueToken(deviceId, expiresAt, secret) {
  const payload = `${deviceId}.${expiresAt}`;
  const sig = await signPayload(payload, secret);
  return `${payload}.${sig}`;
}

async function verifyToken(token, expectedDevice, secret) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [deviceId, expStr, sig] = parts;
  if (expectedDevice && deviceId !== expectedDevice) return null;
  const expiresAt = Number(expStr);
  if (!Number.isFinite(expiresAt)) return null;
  const expected = await signPayload(`${deviceId}.${expiresAt}`, secret);
  if (sig !== expected) return null;
  return { deviceId, expiresAt };
}

async function readStore(key, env) {
  if (env.TRIAL_KV) return env.TRIAL_KV.get(key);
  try {
    const cache = caches.default;
    const hit = await cache.match(
      "https://ruyi-trial.internal/" + encodeURIComponent(key),
    );
    return hit ? await hit.text() : null;
  } catch {
    return null;
  }
}

async function writeStore(key, value, ttlSeconds, env) {
  if (env.TRIAL_KV) {
    await env.TRIAL_KV.put(key, String(value), { expirationTtl: ttlSeconds });
    return;
  }
  try {
    const cache = caches.default;
    await cache.put(
      "https://ruyi-trial.internal/" + encodeURIComponent(key),
      new Response(String(value), {
        headers: { "Cache-Control": `public, max-age=${ttlSeconds}` },
      }),
    );
  } catch {}
}

async function resolveTrial(request, env, secret) {
  const deviceId = (request.headers.get("X-Ruyi-Device") || "").trim();
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(deviceId)) {
    return { ok: false, status: 400, error: "Invalid device ID." };
  }
  const now = Math.floor(Date.now() / 1000);
  const rawToken = (request.headers.get("X-Ruyi-Trial-Token") || "").trim();

  if (rawToken) {
    const verified = await verifyToken(rawToken, deviceId, secret);
    if (!verified) {
      return { ok: false, status: 401, error: "Invalid trial token." };
    }
    const remaining = Math.max(0, verified.expiresAt - now);
    if (remaining <= 0) {
      return { ok: false, status: 403, error: "trial_expired", remaining: 0 };
    }
    return {
      ok: true,
      remaining,
      expiresAt: verified.expiresAt,
      token: rawToken,
    };
  }

  const devKey = "device:" + deviceId;
  const existing = await readStore(devKey, env);
  let startedAt = existing ? Number(existing) : 0;

  if (!startedAt) {
    const ip = request.headers.get("CF-Connecting-IP") || "unknown";
    const ipKey = "ip:" + ip;
    const ipCount = Number((await readStore(ipKey, env)) || 0);
    if (ipCount >= 5) {
      return {
        ok: false,
        status: 403,
        error: "Trial limit reached for this network. Please use your own API key.",
        remaining: 0,
      };
    }
    startedAt = now;
    await writeStore(devKey, startedAt, 60 * 60 * 24 * 30, env);
    await writeStore(ipKey, ipCount + 1, 60 * 60 * 24 * 7, env);
  }

  const expiresAt = startedAt + TRIAL_SECONDS;
  const remaining = Math.max(0, expiresAt - now);
  const token = await issueToken(deviceId, expiresAt, secret);
  if (remaining <= 0) {
    return {
      ok: false,
      status: 403,
      error: "trial_expired",
      remaining: 0,
      token,
    };
  }
  return { ok: true, remaining, expiresAt, token };
}

async function handleApi(request, env, subPath) {
  if (request.method === "GET" && (subPath === "/health" || subPath === "/")) {
    return json({
      ok: true,
      service: "ruyi-trial",
      durationSeconds: TRIAL_SECONDS,
      ready: Boolean(env.DEEPSEEK_API_KEY),
    });
  }

  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  if (!env.DEEPSEEK_API_KEY) {
    return json(
      { error: "Trial server is waiting for DEEPSEEK_API_KEY secret." },
      503,
    );
  }

  const secret = env.TRIAL_SECRET || env.DEEPSEEK_API_KEY;
  const quota = await resolveTrial(request, env, secret);

  if (subPath === "/v1/trial/start") {
    if (!quota.ok) {
      return json(
        { error: quota.error, remaining: quota.remaining ?? 0 },
        quota.status,
        { "X-Ruyi-Trial-Remaining": String(quota.remaining ?? 0) },
      );
    }
    return json(
      {
        ok: true,
        token: quota.token,
        expiresAt: quota.expiresAt * 1000,
        remaining: quota.remaining,
      },
      200,
      {
        "X-Ruyi-Trial-Token": quota.token,
        "X-Ruyi-Trial-Remaining": String(quota.remaining),
      },
    );
  }

  if (!quota.ok) {
    return json(
      { error: quota.error },
      quota.status,
      { "X-Ruyi-Trial-Remaining": String(quota.remaining ?? 0) },
    );
  }

  const commonHeaders = {
    "X-Ruyi-Trial-Token": quota.token,
    "X-Ruyi-Trial-Remaining": String(quota.remaining),
  };

  if (subPath === "/v1/chat/completions") {
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON body" }, 400);
    }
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

  if (subPath === "/v1/tools/asr") {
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

  if (subPath === "/v1/tools/tts") {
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
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return handleApi(request, env, url.pathname.slice(4) || "/");
    }
    return env.ASSETS.fetch(request);
  },
};
