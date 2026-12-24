const ChatCompletions = require("./chat-completions");
const { classifyBusySpeechWithDecision2 } = require("./gemini-decision");
const { normalizeShortcut, SHORTCUT_FORMAT_HINT } = require("./commands");

const base = "https://api.deepseek.com";
const deepseekModels = [{ id: "deepseek-flash", audio: true }];
const openAliases = {
  "google chrome": "chrome",
  safari: "browser",
  finder: "files",
  "system settings": "settings",
  "system preferences": "settings",
  "photo booth": "camera",
  "netease music": "neteasemusic",
  网易云音乐: "neteasemusic",
  微信: "wechat",
  飞书: "lark",
  终端: "terminal",
  豆包: "doubao",
  豆包浏览器: "doubaobrowser",
  备忘录: "notes",
  日历: "calendar",
  计算器: "calculator",
  访达: "files",
  设置: "settings",
  iphone镜像: "iphone_mirroring",
  手机镜像: "iphone_mirroring",
  "iphone 镜像": "iphone_mirroring",
  "iphone mirroring": "iphone_mirroring",
};

function normalizeChord(value) {
  try {
    return normalizeShortcut(value);
  } catch {
    return value.trim().toLowerCase();
  }
}

const stopPattern =
  /^(?:请|麻烦|先|快|立刻|马上|给我)?(?:停|停下|停一下|停下动作|停下来|停止|停止动作|暂停|取消|别动|别动了|不要动|别做了|不要做了|住手|算了|stop|stop it|cancel|pause|halt)(?:吧|了|呀|啊)?$/i;
const draftSubmitPattern =
  /^(?:发送|发射|提交|执行|开始执行|说完了|讲完了|好了|就这样|停止|停下|停止录音|结束|结束录音|send|submit|done|stop)(?:吧|了|呀|啊)?$/i;
const draftSubmitSuffix =
  /[，,。、\s]*(?:执行|开始执行|发送|提交|停止录音|说完了|执行吧|发送吧|提交吧)$/;
const draftCancelPattern =
  /^(?:取消|算了|别发了|不要发|清空|清空草稿|作废|重说|cancel|clear)(?:吧|了|呀|啊)?$/i;
const ignorePattern =
  /^(?:嗯+|啊+|哦+|呃+|唉+|哈+|好|好的|行|可以|收到|没事|继续|不用管|没关系|ok|okay|yeah|yes|uh+|um+|hmm+)$/i;
const conflictPattern =
  /^(?:改成|改为|换成|改一下|改去|不用.+改|别.+改|先别|不对[,，\s]+|不是[,，\s]+|别点|不要点|算了.*(?:打开|去|改)|instead|actually|change to)/i;
const mergePattern =
  /^(?:然后|接着|再|顺便|还有|另外|并且|同时|把(?:它|结果|那个)|帮我再|之后)/;
const trailingClausePattern =
  /(?:然后|接着|并且|或者|顺便|还有|另外|帮我|先把|把|再|打开|搜索|点击|输入|跟他说|让他|叫他|这个|那个|就是|你在|我是|我想|我要|可以|，|,|、)$/;
const shortCompletePattern = /(?:吗|呢|么|吧|了|呀|啊|\?|？|！|!)$/;

async function transcribeWithDeepSeek(request, key, wav, signal) {
  const form = new FormData();
  form.append(
    "file",
    new Blob([Buffer.from(wav.split(",")[1], "base64")], {
      type: "audio/wav",
    }),
    "command.wav",
  );
  const res = await request(base + "/v1/tools/asr", {
    method: "POST",
    headers: { Authorization: "Bearer " + key },
    body: form,
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (!res.ok)
    throw Error(
      {
        401: "Check your DeepSeek API key.",
        402: "DeepSeek needs more credits.",
        413: "Voice clip is too long for DeepSeek ASR.",
        429: "DeepSeek ASR rate limit reached. Try again shortly.",
      }[res.status] ||
        "DeepSeek speech recognition failed (" + res.status + ").",
    );
  const { text } = await res.json();
  if (typeof text !== "string")
    throw Error("Missing transcript from DeepSeek.");
  return text
    .trim()
    .replace(/[.!?。！？]+$/u, "")
    .trim();
}

async function synthesizeWithDeepSeek(request, key, text, signal, play) {
  if (!play || !text?.trim()) return;
  const res = await request(base + "/v1/tools/tts", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      text: text.slice(0, 1000),
      voice_id: "stella",
      format: "wav",
      filter_markdown: true,
    }),
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]),
  });
  if (!res.ok || signal?.aborted) return;
  const audio = new Uint8Array(await res.arrayBuffer());
  if (!signal?.aborted && audio.length) play(audio);
}

class DeepSeek extends ChatCompletions {
  static label = "DeepSeek";
  static endpoint = base + "/chat/completions";
  static transcribeStatus = "Transcribing with DeepSeek…";
  static extraInstructions =
    "Voice transcripts may contain Chinese/English homophone errors (e.g. 「立不立」≈「哔哩哔哩/B站」, 「绘画」≈「会话」). Always ground ambiguous words against visible app names, browser tabs, window titles, and on-screen text first. Coordinates (0,0) start at the very top-left of the full screen including the macOS menu bar, and (1000,1000) is the bottom-right including the Dock; aim at the exact visual center of the target button/tab/row (account for the top menu bar height so you do not click above the target). To switch to or focus a known app, use the 'open' action directly instead of Spotlight (Cmd+Space) or blind clicking; to close/quit a known app, use the 'quit' action directly. Never call copy_region to inspect or zoom in on the screen (it only copies to the user's clipboard and never returns an image). Prefer visible UI clicks or standard app shortcuts over guessing system function keys (e.g. on macOS, organizing/tidying the desktop means using tidy_desktop or right-clicking an empty desktop area -> Use Stacks / Clean Up / Sort By, NOT primary+f3 which only shows the desktop temporarily). In Google Chrome, 「inactive/discarded tabs」(不活跃/休眠标签页) specifically means tabs whose favicon has a dashed circle ring (Memory Saver discarded tabs), NOT all non-active tabs; never call close_chrome_tabs for inactive/discarded tabs—instead focus Chrome, inspect the dashed-ring tab icons (or open a new tab to chrome://discards), and close only those discarded tabs. For 'press' shortcuts, " +
    SHORTCUT_FORMAT_HINT +
    " For open-ended or ambiguous tasks (such as organizing files or cleaning up), either apply the simplest reversible built-in action directly or briefly state a brief plan and ask the user to confirm instead of looping blindly. When calling the desktop tool, always include a brief human-friendly 'doing' (what you are doing right now in the user's language, without coordinates or key names) and optional 'next' (what needs to happen next). For routine UI actions (closing a tab or window, clicking, scrolling, searching, switching apps), act directly via desktop tool without asking unnecessary confirmation when a clear matching target is visible on screen. Only ask confirmation for irreversible actions (sending messages/emails, purchasing, permanently deleting files).";
  static retryValidation = true;
  static guardBusySpeech = true;
  static draftShortcutMs = 300;
  static draftSilenceMs = 900;
  static draftIncompleteMs = 1800;
  static rate = 16000;

  constructor(...args) {
    super(...args);
    this.speech.pauseBlocks = 32;
    this.lastSpokenReply = "";
    this.lastSpokenAt = 0;
  }
  isEchoOfReply(text) {
    if (!this.lastSpokenReply || Date.now() - this.lastSpokenAt > 15000)
      return false;
    const norm = (s) =>
      s.replace(/[\s，,。！？!?;；：:、"'“”‘’()（）]/g, "").toLowerCase();
    const a = norm(text);
    const b = norm(this.lastSpokenReply);
    return a.length >= 2 && b.includes(a);
  }
  draftWaitMs(combined) {
    const clean = combined.trim();
    if (this.shortcuts?.match) {
      // Peek without mutating follow-up scroll state
      const { local } = require("./commands");
      if (local(clean, this.language)) return DeepSeek.draftShortcutMs;
    }
    if (
      trailingClausePattern.test(clean) ||
      (clean.length <= 4 && !shortCompletePattern.test(clean))
    )
      return DeepSeek.draftIncompleteMs;
    return DeepSeek.draftSilenceMs;
  }
  parseDraftSegment(heard, hasDraft) {
    const clean = heard.trim();
    if (!clean || this.isEchoOfReply(clean))
      return { action: "ignore", text: "" };
    if (draftCancelPattern.test(clean)) return { action: "cancel", text: "" };
    if (draftSubmitPattern.test(clean))
      return { action: hasDraft ? "submit" : "ignore", text: "" };
    if (draftSubmitSuffix.test(clean)) {
      const body = clean.replace(draftSubmitSuffix, "").trim();
      if (body || hasDraft) return { action: "submit", text: body };
      return { action: "ignore", text: "" };
    }
    if (clean.length <= 1 || ignorePattern.test(clean))
      return { action: "ignore", text: "" };
    return { action: "append", text: clean };
  }
  options() {
    if (this.thinkingLevel === "off") {
      return { thinking: { type: "disabled" } };
    }
    if (this.thinkingLevel === "high") {
      return {
        thinking: { type: "enabled" },
        reasoning_effort: "high",
      };
    }
    return {
      thinking: { type: "enabled" },
      reasoning_effort: "low",
    };
  }
  async classifyBusySpeech(heard, goal, signal) {
    return classifyBusySpeechWithModel({
      request: this.request,
      endpoint: DeepSeek.endpoint,
      key: this.key,
      geminiKey: this.getGeminiKey?.() || "",
      model: this.model || "deepseek-flash",
      extraBody: { thinking: { type: "disabled" } },
      heard,
      goal,
      signal,
    });
  }
  normalizeSteps(steps) {
    if (!Array.isArray(steps)) return steps;
    return steps.map((raw) => {
      if (!raw || typeof raw !== "object") return raw;
      const step = { ...raw };
      if (
        ["open", "quit", "type", "press", "label", "switch_display"].includes(
          step.action,
        ) &&
        (typeof step.text !== "string" || !step.text)
      ) {
        if (step.action === "switch_display") {
          const dispFallback = [
            step.text,
            step.display,
            step.screen,
            step.monitor,
            step.target,
            step.index,
            step.direction,
            step.value,
          ].find(
            (v) =>
              (typeof v === "string" && v.trim()) ||
              (typeof v === "number" && Number.isFinite(v)),
          );
          if (dispFallback != null) step.text = String(dispFallback).trim();
        } else {
          const fallback = [
            step.value,
            step.key,
            step.keys,
            step.shortcut,
            step.app,
            step.name,
            step.content,
            step.label,
          ].find((v) => typeof v === "string" && v.trim());
          if (fallback) step.text = fallback;
        }
      }
      if (
        (step.action === "open" || step.action === "quit") &&
        typeof step.text === "string"
      ) {
        const key = step.text.trim().toLowerCase();
        step.text = openAliases[key] || openAliases[step.text.trim()] || key;
      }
      if (step.action === "press" && typeof step.text === "string") {
        step.text = normalizeChord(step.text);
      }
      if (step.action === "scroll") {
        const dy =
          step.dy ?? step.delta_y ?? step.deltaY ?? step.amount ?? step.pixels;
        if (typeof dy === "number" && Number.isFinite(dy))
          step.dy = Math.round(dy);
      }
      if (
        step.action === "record" &&
        typeof step.seconds === "number" &&
        Number.isFinite(step.seconds)
      ) {
        step.seconds = Math.round(step.seconds);
      }
      return step;
    });
  }
  async voiceReady() {
    if (!this.key) throw Error("Add your DeepSeek API key in Settings.");
  }
  async transcribe(wav, signal) {
    return transcribeWithDeepSeek(this.request, this.key, wav, signal);
  }
  async synthesize(text, signal) {
    if (!this.play || !text?.trim()) return;
    this.lastSpokenReply = text;
    this.lastSpokenAt = Date.now();
    return synthesizeWithDeepSeek(
      this.request,
      this.key,
      text,
      signal,
      this.play,
    );
  }
}
async function classifyBusySpeechWithModel({
  request,
  endpoint,
  key = "",
  geminiKey = "",
  model,
  extraBody = {},
  heard,
  goal,
  signal,
}) {
  const clean = heard.trim();
  if (!clean || clean.length <= 1 || ignorePattern.test(clean)) return "IGNORE";
  if (stopPattern.test(clean)) return "STOP";
  if (conflictPattern.test(clean)) return "CONFLICT";
  if (goal && mergePattern.test(clean)) return "MERGE";
  if (!goal) return "CONFLICT";
  if (geminiKey) {
    try {
      const verdict = await classifyBusySpeechWithDecision2({
        apiKey: geminiKey,
        heard: clean,
        goal,
        request,
        signal,
      });
      if (verdict) return verdict;
    } catch {
      if (signal?.aborted) return "IGNORE";
    }
  }
  try {
    const res = await request(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      headers: {
        ...(key ? { Authorization: "Bearer " + key } : {}),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        max_tokens: 16,
        ...extraBody,
        messages: [
          {
            role: "system",
            content:
              "你是桌面助手的多任务上下文关联判断器。只输出一个大写英文单词：STOP、MERGE、QUEUE、CONFLICT 或 IGNORE。",
          },
          {
            role: "user",
            content:
              `当前正在执行的桌面任务：「${goal}」\n` +
              `麦克风刚刚听到一句话：「${clean}」\n` +
              "判断这句话与当前任务的关系：\n" +
              "- STOP：明确要求停止、暂停或取消当前动作\n" +
              "- MERGE：与当前任务直接关联，是对当前任务的续说、补充细节或紧接着的下一步操作，应合并为同一条任务执行\n" +
              "- QUEUE：是一条新的、独立的可执行电脑指令，与当前任务无直接关联且不冲突，应排在当前任务后面顺次执行\n" +
              "- CONFLICT：与当前任务直接冲突、否定前一条指令，或要求改做另一件替代任务（需先停止前一条）\n" +
              "- IGNORE：纯环境音、旁人说话、自言自语、纯语气词或非电脑指令的闲聊\n" +
              "注意：如果句子开头带有「啊，」「嗯，」「呃，」等语气词但后面是明确的操作、总结、查看或电脑指令（如「啊，帮我总结前10条消息」），仍属于可执行指令（通常判为 QUEUE 或 MERGE），不要判为 IGNORE。\n" +
              "只回复 STOP、MERGE、QUEUE、CONFLICT 或 IGNORE。",
          },
        ],
      }),
    });
    if (!res.ok) return "IGNORE";
    const verdict = (await res.json()).choices?.[0]?.message?.content
      ?.trim()
      .toUpperCase();
    if (verdict?.includes("STOP")) return "STOP";
    if (verdict?.includes("MERGE")) return "MERGE";
    if (verdict?.includes("QUEUE")) return "QUEUE";
    if (verdict?.includes("CONFLICT")) return "CONFLICT";
    return "IGNORE";
  } catch {
    return "IGNORE";
  }
}

module.exports = {
  DeepSeek,
  deepseekModels,
  classifyBusySpeechWithModel,
  transcribeWithDeepSeek,
  synthesizeWithDeepSeek,
};
