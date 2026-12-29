const { existsSync } = require("node:fs");
const path = require("node:path");
const { Worker } = require("node:worker_threads");

const DEFAULT_TTS_VOICE = "suqing";
const DEFAULT_TTS_SPEED = 1;
const TTS_VOICES = [
  { id: "suqing", label: "苏晴（女声）" },
  { id: "linxi", label: "林溪（女声）" },
  { id: "luchuan", label: "陆川（男声）" },
];
const VALID_TTS_VOICES = new Set(TTS_VOICES.map((voice) => voice.id));
const DEFAULT_ASSETS_DIR = path.resolve(__dirname, "..", "assets", "mili-tts");

function normalizeTtsVoice(voice) {
  if (typeof voice !== "string") return DEFAULT_TTS_VOICE;
  const normalized = voice.trim().toLowerCase();
  return VALID_TTS_VOICES.has(normalized) ? normalized : DEFAULT_TTS_VOICE;
}

function normalizeTtsSpeed(speed) {
  if (speed === null || speed === undefined || speed === "") {
    return DEFAULT_TTS_SPEED;
  }
  const parsed = Number(speed);
  if (!Number.isFinite(parsed)) return DEFAULT_TTS_SPEED;
  const clamped = Math.max(0.6, Math.min(1.6, parsed));
  return Math.round(clamped * 100) / 100;
}

function cleanTextForSpeech(text, maxChars = 1200) {
  if (typeof text !== "string") return "";

  let out = text.replace(/\r\n?/g, "\n");

  // Remove fenced code blocks (``` or ~~~)
  out = out.replace(/```[\s\S]*?```/g, " ");
  out = out.replace(/~~~[\s\S]*?~~~/g, " ");

  // Convert Markdown images ![alt](url) -> alt, then links [label](url) -> label
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

  // Strip bare URLs
  out = out.replace(/https?:\/\/\S+/g, "");

  // Unwrap inline code backticks
  out = out.replace(/`([^`]+)`/g, "$1");

  // Strip Markdown table separator rows, then replace table pipes with spaces
  out = out.replace(/^\s*\|?[\s:-]+\|[\s|:-]*$/gm, "");
  out = out.replace(/\|/g, " ");

  // Strip horizontal rules, headings, blockquotes, and list bullets
  out = out.replace(/^\s*(?:[-*_]\s*){3,}$/gm, "");
  out = out.replace(/^\s*#{1,6}\s+/gm, "");
  out = out.replace(/^\s*>\s?/gm, "");
  out = out.replace(/^\s*[-*+]\s+/gm, "");

  // Strip HTML tags
  out = out.replace(/<[^>]+>/g, "");

  // Strip bold, italic, and strikethrough markers
  out = out.replace(/\*\*([\s\S]*?)\*\*/g, "$1");
  out = out.replace(/__([\s\S]*?)__/g, "$1");
  out = out.replace(/~~([\s\S]*?)~~/g, "$1");
  out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "$1");
  out = out.replace(/(?<!\w)_([^_\n]+)_(?!\w)/g, "$1");

  // Normalize whitespace while preserving paragraph breaks
  out = out
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .trim();

  if (!out) return "";

  if (Number.isFinite(maxChars) && maxChars > 0 && out.length > maxChars) {
    const slice = out.slice(0, maxChars);
    const minCut = Math.floor(maxChars * 0.5);
    let cutIndex = -1;
    for (let i = slice.length - 1; i >= minCut; i--) {
      const ch = slice[i];
      if (
        ch === "。" ||
        ch === "！" ||
        ch === "？" ||
        ch === "!" ||
        ch === "?" ||
        ch === "；" ||
        ch === ";" ||
        ch === "\n"
      ) {
        cutIndex = i + 1;
        break;
      }
      if (ch === "." && (i === slice.length - 1 || /\s/.test(slice[i + 1]))) {
        cutIndex = i + 1;
        break;
      }
    }
    out = (cutIndex > 0 ? slice.slice(0, cutIndex) : slice).trim();
  }

  return out;
}

function encodeWav(samples, sampleRate = 24000) {
  const length = samples ? samples.length : 0;
  const rate =
    Number.isFinite(Number(sampleRate)) && Number(sampleRate) > 0
      ? Math.round(Number(sampleRate))
      : 24000;
  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);

  const writeAscii = (offset, str) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + length * 2, true);
  writeAscii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, length * 2, true);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    const raw = samples[i];
    const clamped = Number.isFinite(raw) ? Math.max(-1, Math.min(1, raw)) : 0;
    view.setInt16(offset, Math.round(clamped * 32767), true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

function createLocalTTS({
  assetsDir = DEFAULT_ASSETS_DIR,
  workerPath = path.join(__dirname, "tts-worker.js"),
  getOptions,
} = {}) {
  let worker = null;
  let nextId = 0;
  let active = null;
  let warmupPending = null;
  let closed = false;

  function isAvailable() {
    return (
      existsSync(path.join(assetsDir, "manifest.json")) &&
      existsSync(path.join(assetsDir, "yomi.gguf")) &&
      existsSync(path.join(assetsDir, "suqing.gguf"))
    );
  }

  function settleActive(fn) {
    if (!active) return;
    const current = active;
    active = null;
    current.cleanup();
    fn(current);
  }

  function cancelActive(notifyWorker = true) {
    if (!active) return;
    const current = active;
    active = null;
    current.cleanup();
    if (notifyWorker && worker) {
      worker.postMessage({ type: "stop", id: current.id });
    }
    current.resolve({
      id: current.id,
      chunks: current.chunks,
      aborted: true,
    });
  }

  function ensureWorker() {
    if (worker) return worker;

    const w = new Worker(workerPath, {
      workerData: { assetsDir },
    });
    worker = w;

    w.on("message", (msg) => {
      if (!msg || typeof msg !== "object") return;

      if (msg.type === "ready") {
        if (warmupPending) {
          const pending = warmupPending;
          warmupPending = null;
          pending.resolve({
            sampleRate: msg.sampleRate,
            hop: msg.hop,
          });
        }
        return;
      }

      if (msg.type === "chunk") {
        if (active && active.id === msg.id) {
          const wav =
            msg.wav instanceof Uint8Array ? msg.wav : new Uint8Array(msg.wav);
          active.chunks.push(wav);
          if (typeof active.onChunk === "function") {
            active.onChunk(wav, {
              id: msg.id,
              index: msg.index,
              total: msg.total,
            });
          }
        }
        return;
      }

      if (msg.type === "done") {
        if (active && active.id === msg.id) {
          settleActive((current) =>
            current.resolve({
              id: current.id,
              chunks: current.chunks,
              aborted: false,
            }),
          );
        }
        return;
      }

      if (msg.type === "cancelled") {
        if (active && active.id === msg.id) {
          settleActive((current) =>
            current.resolve({
              id: current.id,
              chunks: current.chunks,
              aborted: true,
            }),
          );
        }
        return;
      }

      if (msg.type === "error") {
        const err = new Error(msg.message || "TTS worker error");
        if (msg.id === 0 && warmupPending) {
          const pending = warmupPending;
          warmupPending = null;
          pending.reject(err);
          return;
        }
        if (active && active.id === msg.id) {
          settleActive((current) => current.reject(err));
        }
      }
    });

    w.on("error", (err) => {
      if (worker === w) worker = null;
      if (warmupPending) {
        const pending = warmupPending;
        warmupPending = null;
        pending.reject(err);
      }
      if (active) {
        settleActive((current) => current.reject(err));
      }
    });

    w.on("exit", (code) => {
      if (worker === w) worker = null;
      if (warmupPending) {
        const pending = warmupPending;
        warmupPending = null;
        if (closed) {
          pending.resolve({ sampleRate: 24000, hop: 256, closed: true });
        } else {
          pending.reject(new Error(`TTS worker exited with code ${code}`));
        }
      }
      if (active) {
        if (closed) {
          settleActive((current) =>
            current.resolve({
              id: current.id,
              chunks: current.chunks,
              aborted: true,
            }),
          );
        } else {
          settleActive((current) =>
            current.reject(new Error(`TTS worker exited with code ${code}`)),
          );
        }
      }
    });

    return w;
  }

  function synthesize(text, { signal, voice, speed, pitch = 0, onChunk } = {}) {
    const cleaned = cleanTextForSpeech(text);
    if (!cleaned || signal?.aborted) {
      return Promise.resolve({
        id: 0,
        chunks: [],
        aborted: Boolean(signal?.aborted),
      });
    }

    cancelActive(true);

    const opts = typeof getOptions === "function" ? getOptions() : null;
    const effectiveVoice = normalizeTtsVoice(voice ?? opts?.voice);
    const effectiveSpeed = normalizeTtsSpeed(speed ?? opts?.speed);
    const effectivePitch = Number.isFinite(Number(pitch)) ? Number(pitch) : 0;

    closed = false;
    const w = ensureWorker();
    const id = ++nextId;

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (active && active.id === id) {
          cancelActive(true);
        }
      };

      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      const cleanup = () => {
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
      };

      active = {
        id,
        chunks: [],
        onChunk,
        resolve,
        reject,
        cleanup,
      };

      w.postMessage({
        type: "speak",
        id,
        text: cleaned,
        voice: effectiveVoice,
        speed: effectiveSpeed,
        pitch: effectivePitch,
      });
    });
  }

  function stop() {
    if (active) {
      cancelActive(true);
    } else if (worker) {
      worker.postMessage({ type: "stop" });
    }
  }

  function warmup(voice) {
    closed = false;
    const opts = typeof getOptions === "function" ? getOptions() : null;
    const effectiveVoice = normalizeTtsVoice(voice ?? opts?.voice);
    const w = ensureWorker();

    if (warmupPending) return warmupPending.promise;

    let resolvePending;
    let rejectPending;
    const promise = new Promise((resolve, reject) => {
      resolvePending = resolve;
      rejectPending = reject;
    });
    warmupPending = {
      promise,
      resolve: resolvePending,
      reject: rejectPending,
    };

    w.postMessage({ type: "warmup", voice: effectiveVoice });
    return promise;
  }

  async function close() {
    closed = true;
    cancelActive(false);
    if (warmupPending) {
      const pending = warmupPending;
      warmupPending = null;
      pending.resolve({ sampleRate: 24000, hop: 256, closed: true });
    }
    if (worker) {
      const w = worker;
      worker = null;
      await w.terminate();
    }
  }

  return {
    isAvailable,
    synthesize,
    stop,
    warmup,
    close,
  };
}

module.exports = {
  DEFAULT_TTS_VOICE,
  DEFAULT_TTS_SPEED,
  TTS_VOICES,
  DEFAULT_ASSETS_DIR,
  normalizeTtsVoice,
  normalizeTtsSpeed,
  cleanTextForSpeech,
  encodeWav,
  createLocalTTS,
};
