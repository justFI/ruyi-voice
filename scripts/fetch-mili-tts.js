#!/usr/bin/env node
// Downloads the official Apache-2.0 mili-tts WebAssembly runtime and GGUF models
// into assets/mili-tts/ for fully offline desktop TTS synthesis.
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const BASE_URL =
  process.env.MILI_TTS_BASE_URL || "https://kevinzhow.github.io/mili-tts/";
const OUT_DIR = path.resolve(__dirname, "..", "assets", "mili-tts");

const VOICE_LABELS = {
  suqing: { label: "苏晴（女声）", gender: "female" },
  linxi: { label: "林溪（女声）", gender: "female" },
  luchuan: { label: "陆川（男声）", gender: "male" },
};

async function fetchBuffer(relPath) {
  const url = new URL(relPath, BASE_URL).href;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download ${url}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

async function downloadFile(remotePath, localName, expectedSize) {
  const buf = await fetchBuffer(remotePath);
  if (typeof expectedSize === "number" && buf.length !== expectedSize) {
    throw new Error(
      `Size mismatch for ${localName}: expected ${expectedSize}, got ${buf.length}`,
    );
  }
  const dest = path.join(OUT_DIR, localName);
  fs.writeFileSync(dest, buf);
  return {
    file: localName,
    source: remotePath,
    size: buf.length,
    sha256: sha256(buf),
  };
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const manifestRes = await fetch(new URL("files.json", BASE_URL).href);
  if (!manifestRes.ok) {
    throw new Error(`Failed to fetch files.json: ${manifestRes.status}`);
  }
  const remote = await manifestRes.json();

  console.log("Downloading mili-tts runtime and models into", OUT_DIR);
  const [simdWasm, simdGlue, relaxedWasm, relaxedGlue, yomi] =
    await Promise.all([
      downloadFile(remote.simd.wasm.name, "simd.wasm", remote.simd.wasm.size),
      downloadFile(remote.simd.glue, "simd.mjs"),
      downloadFile(
        remote.relaxed.wasm.name,
        "relaxed.wasm",
        remote.relaxed.wasm.size,
      ),
      downloadFile(remote.relaxed.glue, "relaxed.mjs"),
      downloadFile(remote.yomi.name, "yomi.gguf", remote.yomi.size),
    ]);

  const voices = [];
  for (const entry of remote.voices) {
    const id = entry.voice;
    const saved = await downloadFile(
      entry.file.name,
      `${id}.gguf`,
      entry.file.size,
    );
    const meta = VOICE_LABELS[id] || { label: id, gender: "unknown" };
    voices.push({
      id,
      label: meta.label,
      gender: meta.gender,
      who: entry.who || 0,
      ...saved,
    });
  }

  const manifest = {
    source: "https://github.com/kevinzhow/mili-tts",
    license: "Apache-2.0",
    baseUrl: BASE_URL,
    sampleRate: 24000,
    hop: 256,
    runtime: {
      simd: { wasm: simdWasm, glue: simdGlue },
      relaxed: { wasm: relaxedWasm, glue: relaxedGlue },
    },
    yomi,
    voices,
  };

  fs.writeFileSync(
    path.join(OUT_DIR, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  const totalBytes =
    simdWasm.size +
    simdGlue.size +
    relaxedWasm.size +
    relaxedGlue.size +
    yomi.size +
    voices.reduce((sum, v) => sum + v.size, 0);
  console.log(
    `Done. Saved ${voices.length} voices + yomi + simd/relaxed WASM (${(totalBytes / 1024 / 1024).toFixed(2)} MiB).`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
