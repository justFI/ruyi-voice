// Local offline mili-tts synthesis worker running in an isolated worker_thread.
const { workerData, parentPort } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { encodeWav, normalizeTtsVoice } = require("./tts");

const assetsDir =
  workerData?.assetsDir || path.resolve(__dirname, "..", "assets", "mili-tts");

const RELAXED_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 15, 1,
  13, 0, 65, 1, 253, 15, 65, 2, 253, 15, 253, 128, 2, 11,
]);
const relaxed = WebAssembly.validate(RELAXED_SIMD_PROBE);

let mod = null;
let mili = null;
let sampleRate = 24000;
let hop = 256;
let runtimePromise = null;
const loadedVoices = new Map();
let currentId = 0;

function loudness(audio, size) {
  const out = [];
  for (let at = 0; at < audio.length; at += size) {
    const end = Math.min(audio.length, at + size);
    let sum = 0;
    for (let i = at; i < end; i++) sum += audio[i] * audio[i];
    out.push(Math.min(1, Math.sqrt(sum / (end - at)) * 4));
  }
  return out;
}

function rest(text, { symbols, symbol_spans: spans }, next) {
  const ends = spans.findLast(Boolean)?.utf16_end;
  const begins = next?.symbol_spans.find(Boolean)?.utf16_start;
  if (begins === undefined) return 0;
  if (/[\n\r]/.test(text.slice(ends, begins))) return 0.75;
  const mark = symbols.at(-2);
  return /^[.!?…]$/.test(mark) ? 0.5 : /^[,;]$/.test(mark) ? 0.25 : 0;
}

function rested(audio, seconds, rate, hopSize) {
  const size = rate / 100;
  const loud = loudness(audio, size);
  const last = loud.findLastIndex((v) => v > 0.04);
  const frames = Math.ceil(
    ((last + 1) * size + seconds * rate - audio.length) / hopSize,
  );
  if (!seconds || frames <= 0) return audio;
  const out = new Float32Array(audio.length + frames * hopSize);
  out.set(audio);
  return out;
}

async function importGlue(gluePath) {
  const source = readFileSync(gluePath, "utf8");
  try {
    return await import(
      "data:text/javascript;base64," +
        Buffer.from(source, "utf8").toString("base64")
    );
  } catch {
    return await import(pathToFileURL(gluePath).href);
  }
}

async function ensureRuntime() {
  if (mili) return;
  if (runtimePromise) {
    await runtimePromise;
    return;
  }

  runtimePromise = (async () => {
    const variant = relaxed ? "relaxed" : "simd";
    const gluePath = path.join(assetsDir, `${variant}.mjs`);
    const wasmPath = path.join(assetsDir, `${variant}.wasm`);
    const yomiPath = path.join(assetsDir, "yomi.gguf");

    const loadedMod = await importGlue(gluePath);
    await loadedMod.default({ module_or_path: readFileSync(wasmPath) });

    const instance = new loadedMod.Mili();
    instance.load_yomi(readFileSync(yomiPath));

    mod = loadedMod;
    mili = instance;
    sampleRate = instance.sample_rate() || 24000;
    hop = instance.hop() || 256;
  })();

  try {
    await runtimePromise;
  } catch (err) {
    runtimePromise = null;
    throw err;
  }
}

function ensureVoice(voice) {
  const id = normalizeTtsVoice(voice);
  if (loadedVoices.has(id)) return loadedVoices.get(id);

  const bytes = readFileSync(path.join(assetsDir, `${id}.gguf`));
  const at = mod.reserve(bytes.length);
  new Uint8Array(mod.wasm_memory().buffer, at, bytes.length).set(bytes);
  const modelIndex = mili.load_voice();

  const warm = mili.speak(
    ["<bos>", "a", "<eos>"],
    new Uint8Array([0, 1, 0]),
    modelIndex,
    0,
    1,
    0,
    0,
  );
  warm.free();

  loadedVoices.set(id, modelIndex);
  return modelIndex;
}

async function handleWarmup(msg) {
  try {
    await ensureRuntime();
    ensureVoice(msg.voice);
    parentPort.postMessage({ type: "ready", sampleRate, hop });
  } catch (err) {
    parentPort.postMessage({
      type: "error",
      id: 0,
      message: err?.message || String(err),
    });
  }
}

async function handleSpeak(msg) {
  const { id, text, voice, speed = 1, pitch = 0 } = msg;
  currentId = id;

  try {
    await ensureRuntime();
    if (currentId !== id) {
      parentPort.postMessage({ type: "cancelled", id });
      return;
    }

    const modelIndex = ensureVoice(voice);
    if (currentId !== id) {
      parentPort.postMessage({ type: "cancelled", id });
      return;
    }

    const inputText = String(text || "");
    const sentences = JSON.parse(mili.read(inputText));
    const effectiveSpeed =
      Number.isFinite(Number(speed)) && Number(speed) > 0 ? Number(speed) : 1;
    const effectivePitch = Number.isFinite(Number(pitch)) ? Number(pitch) : 0;

    for (const [index, sentence] of sentences.entries()) {
      if (currentId !== id) {
        parentPort.postMessage({ type: "cancelled", id });
        return;
      }

      const speech = mili.speak(
        sentence.symbols,
        Uint8Array.from(sentence.tones),
        modelIndex,
        0,
        effectiveSpeed,
        effectivePitch,
        0,
      );
      let rawAudio;
      try {
        rawAudio = speech.audio();
      } finally {
        speech.free();
      }

      const restSeconds =
        rest(inputText, sentence, sentences[index + 1]) / effectiveSpeed;
      const audio = rested(rawAudio, restSeconds, sampleRate, hop);
      const wav = encodeWav(audio, sampleRate);

      parentPort.postMessage(
        {
          type: "chunk",
          id,
          index,
          total: sentences.length,
          wav,
        },
        [wav.buffer],
      );

      await new Promise((resolve) => setImmediate(resolve));
    }

    if (currentId === id) {
      parentPort.postMessage({ type: "done", id });
    } else {
      parentPort.postMessage({ type: "cancelled", id });
    }
  } catch (err) {
    parentPort.postMessage({
      type: "error",
      id,
      message: err?.message || String(err),
    });
  }
}

parentPort.on("message", (msg) => {
  if (!msg || typeof msg !== "object") return;

  if (msg.type === "warmup") {
    void handleWarmup(msg);
    return;
  }

  if (msg.type === "stop") {
    if (!msg.id || msg.id === currentId) {
      currentId = 0;
    }
    return;
  }

  if (msg.type === "speak") {
    void handleSpeak(msg);
  }
});
