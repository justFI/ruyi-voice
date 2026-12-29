const { describe, it, after } = require("node:test");
const assert = require("node:assert/strict");
const {
  DEFAULT_TTS_VOICE,
  DEFAULT_TTS_SPEED,
  TTS_VOICES,
  normalizeTtsVoice,
  normalizeTtsSpeed,
  cleanTextForSpeech,
  encodeWav,
  createLocalTTS,
} = require("../app/tts");

function assertValidWav(wav, expectedSampleRate = 24000) {
  assert.ok(wav instanceof Uint8Array, "wav should be a Uint8Array");
  assert.ok(wav.byteLength > 44, "wav should contain PCM audio payload");
  const header = Buffer.from(wav.buffer, wav.byteOffset, 44);
  assert.equal(header.toString("ascii", 0, 4), "RIFF");
  assert.equal(header.toString("ascii", 8, 12), "WAVE");
  assert.equal(header.toString("ascii", 12, 16), "fmt ");
  assert.equal(header.readUInt16LE(20), 1, "PCM format");
  assert.equal(header.readUInt16LE(22), 1, "mono channel");
  assert.equal(header.readUInt32LE(24), expectedSampleRate, "sample rate");
  assert.equal(header.readUInt16LE(34), 16, "16-bit PCM");
  assert.equal(header.toString("ascii", 36, 40), "data");
  assert.equal(header.readUInt32LE(40), wav.byteLength - 44, "data size");

  const pcm = new DataView(
    wav.buffer,
    wav.byteOffset + 44,
    wav.byteLength - 44,
  );
  let hasNonZero = false;
  for (let i = 0; i < pcm.byteLength; i += 2) {
    if (pcm.getInt16(i, true) !== 0) {
      hasNonZero = true;
      break;
    }
  }
  assert.ok(hasNonZero, "PCM payload should not be completely silent");
}

describe("tts helpers", () => {
  it("normalizes voice ids with fallback to default", () => {
    assert.equal(DEFAULT_TTS_VOICE, "suqing");
    assert.equal(TTS_VOICES.length, 3);
    assert.equal(normalizeTtsVoice("suqing"), "suqing");
    assert.equal(normalizeTtsVoice("LINXI"), "linxi");
    assert.equal(normalizeTtsVoice(" luchuan "), "luchuan");
    assert.equal(normalizeTtsVoice("unknown"), "suqing");
    assert.equal(normalizeTtsVoice(null), "suqing");
    assert.equal(normalizeTtsVoice(undefined), "suqing");
  });

  it("normalizes and clamps speed", () => {
    assert.equal(DEFAULT_TTS_SPEED, 1);
    assert.equal(normalizeTtsSpeed(undefined), 1);
    assert.equal(normalizeTtsSpeed(""), 1);
    assert.equal(normalizeTtsSpeed("not-a-number"), 1);
    assert.equal(normalizeTtsSpeed(0.2), 0.6);
    assert.equal(normalizeTtsSpeed(2.5), 1.6);
    assert.equal(normalizeTtsSpeed(1.156), 1.16);
    assert.equal(normalizeTtsSpeed("1.25"), 1.25);
  });

  it("cleans Markdown, links, code, tables, and HTML for speech", () => {
    const md = [
      "# 标题测试",
      "> 引用说明",
      "- **粗体** 和 *斜体* 以及 ~~删除线~~",
      "访问 [官方文档](https://example.com/docs) 或 https://example.com/raw",
      "查看 ![示意图](https://example.com/a.png) 和 `npm test` 命令",
      "```js",
      "const hidden = 42;",
      "```",
      "| 名称 | 状态 |",
      "| --- | :---: |",
      "| Chrome | 已打开 |",
      "---",
      "<span>纯文本</span>",
    ].join("\n");

    const cleaned = cleanTextForSpeech(md);
    assert.ok(cleaned.includes("标题测试"));
    assert.ok(cleaned.includes("引用说明"));
    assert.ok(cleaned.includes("粗体 和 斜体 以及 删除线"));
    assert.ok(cleaned.includes("访问 官方文档"));
    assert.ok(cleaned.includes("示意图"));
    assert.ok(cleaned.includes("npm test"));
    assert.ok(cleaned.includes("Chrome 已打开"));
    assert.ok(cleaned.includes("纯文本"));
    assert.ok(!cleaned.includes("https://"));
    assert.ok(!cleaned.includes("const hidden"));
    assert.ok(!cleaned.includes("```"));
    assert.ok(!cleaned.includes("---"));
    assert.ok(!cleaned.includes("<span>"));
    assert.ok(!cleaned.includes("**"));
  });

  it("handles empty, code-only, and truncated text", () => {
    assert.equal(cleanTextForSpeech(""), "");
    assert.equal(cleanTextForSpeech(null), "");
    assert.equal(cleanTextForSpeech("```py\nprint(1)\n```"), "");

    const longText =
      "第一句话已经完成了。第二句话也很清晰。第三句话用来测试截断边界，确保不会生硬切断句子。";
    const truncated = cleanTextForSpeech(longText, 24);
    assert.ok(truncated.length <= 24);
    assert.equal(truncated, "第一句话已经完成了。第二句话也很清晰。");
  });

  it("encodes 16-bit mono WAV header and clamps out-of-range samples", () => {
    const samples = new Float32Array([-2, -1, 0, 0.5, 1, 2, Number.NaN]);
    const wav = encodeWav(samples, 24000);
    assertValidWav(wav, 24000);
    assert.equal(wav.byteLength, 44 + samples.length * 2);

    const view = new DataView(wav.buffer, wav.byteOffset + 44);
    assert.equal(view.getInt16(0, true), -32767);
    assert.equal(view.getInt16(2, true), -32767);
    assert.equal(view.getInt16(4, true), 0);
    assert.equal(view.getInt16(8, true), 32767);
    assert.equal(view.getInt16(10, true), 32767);
    assert.equal(view.getInt16(12, true), 0);
  });
});

describe("createLocalTTS end-to-end", () => {
  const tts = createLocalTTS();

  after(async () => {
    await tts.close();
  });

  it("reports local assets as available", () => {
    assert.equal(tts.isAvailable(), true);
  });

  it("synthesizes multi-sentence Chinese + English tech text into valid WAV chunks", async () => {
    const streamed = [];
    const result = await tts.synthesize(
      "你好，我是如意。今天帮你打开 Chrome 浏览器，一切已就绪。",
      {
        voice: "suqing",
        speed: 1,
        onChunk(wav, meta) {
          streamed.push({ wav, meta });
        },
      },
    );

    assert.equal(result.aborted, false);
    assert.ok(result.chunks.length >= 1, "should produce at least 1 chunk");
    assert.equal(streamed.length, result.chunks.length);
    for (const wav of result.chunks) {
      assertValidWav(wav, 24000);
    }
  });

  it("supports switching voice and speed", async () => {
    const result = await tts.synthesize("切换到陆川男声并稍微加快语速。", {
      voice: "luchuan",
      speed: 1.15,
    });

    assert.equal(result.aborted, false);
    assert.ok(result.chunks.length >= 1);
    for (const wav of result.chunks) {
      assertValidWav(wav, 24000);
    }
  });

  it("resolves cleanly when aborted via AbortController or stop()", async () => {
    const ac = new AbortController();
    ac.abort();
    const preAborted = await tts.synthesize("这段不会合成。", {
      signal: ac.signal,
    });
    assert.equal(preAborted.aborted, true);
    assert.equal(preAborted.chunks.length, 0);

    const ac2 = new AbortController();
    const longSpeech = [
      "第一句开始播报当前任务进度。",
      "第二句继续说明正在检查系统状态。",
      "第三句介绍接下来的操作步骤。",
      "第四句确认所有配置已经就绪。",
    ].join("\n");

    const promise = tts.synthesize(longSpeech, {
      signal: ac2.signal,
      onChunk() {
        ac2.abort();
      },
    });
    const abortedResult = await promise;
    assert.equal(abortedResult.aborted, true);

    const stopPromise = tts.synthesize(longSpeech);
    tts.stop();
    const stoppedResult = await stopPromise;
    assert.equal(stoppedResult.aborted, true);
  });
});
