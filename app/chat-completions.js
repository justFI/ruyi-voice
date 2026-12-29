const { Speech } = require("./speech");
const {
  tool,
  validate,
  LocalCommands,
  SHORTCUT_FORMAT_HINT,
} = require("./commands");
const { AgentRuntime } = require("./agent");
const { assessStepProgressWithDecision2 } = require("./gemini-decision");

const COMPLEX_TASK_PATTERN =
  /(?:安装|配置|归档|迁移|部署|install|setup|configure|migrate|and then)/i;

function isComplexDesktopTask(text) {
  return (
    typeof text === "string" &&
    text.trim().length >= 12 &&
    COMPLEX_TASK_PATTERN.test(text)
  );
}

const IDLE_NOISE_PATTERN =
  /^(?:嗯+|啊+|哦+|呃+|唉+|哈+|ok|okay|uh+|um+|hmm+)$/i;

function isFatalActionError(err, signal) {
  if (signal?.aborted) return true;
  if (!err) return false;
  if (err.name === "AbortError" || err.name === "TimeoutError") return true;
  const msg = typeof err.message === "string" ? err.message : "";
  return /^(?:Cancelled|Canceled|Aborted)\b|timed out|timeout|Allow Accessibility|Screen capture timed out|Input requires Hyprland/i.test(
    msg,
  );
}

function formatToolErrorReply(errorMessage, phase = "validation") {
  const prefix =
    phase === "execution"
      ? `Desktop action failed (${errorMessage}).`
      : `Invalid desktop step (${errorMessage}).`;
  return (
    prefix +
    " Every step needs a valid action; open/quit/type/press/label require a non-empty string field 'text'; scroll requires integer 'dy' (-3000..3000); coordinates x,y must be 0..1000. For 'press' shortcuts: " +
    SHORTCUT_FORMAT_HINT +
    " Fix the arguments or try an alternative UI action (e.g. clicking the button directly) and retry."
  );
}

class ChatCompletions {
  constructor(key, callbacks, request = fetch) {
    Object.assign(this, callbacks);
    this.shortcuts ??= new LocalCommands();
    this.key = key;
    this.request = request;
    this.agent =
      callbacks?.agent ||
      new AgentRuntime({
        storageDir: callbacks?.storageDir || null,
        dataDir: callbacks?.dataDir || null,
        personality: callbacks?.personality || "",
        personalityPath: callbacks?.personalityPath || "",
        maxRecentTurns: callbacks?.maxRecentTurns,
      });
    this.history = this.agent.getHistory();
    this.running = false;
    this.currentGoal = "";
    this.taskQueue = [];
    this.draftParts = [];
    this.draftPending = 0;
    this.draftTimer = null;
    this.draftQueue = Promise.resolve();
    this.draftProbe = null;
    this.lastSpeechEndAt = 0;
    this.lastSpokenReply = "";
    this.lastSpokenAt = 0;
    this.lastAsrText = "";
    this.lastAsrError = "";
    this.rate = this.constructor.rate;
    this.speech = new Speech(
      () => {
        if (this.constructor.guardBusySpeech) {
          this.stopPlay?.();
          if (!this.running) {
            clearTimeout(this.draftTimer);
            this.draftTimer = null;
            this.activity?.(
              this.draftParts.length ? "继续聆听补充…" : "正在听你说话…",
            );
          }
          return;
        }
        this.interrupt();
        this.status("Listening…");
      },
      (audio) => {
        if (this.constructor.guardBusySpeech) {
          if (this.running) {
            this.handleBusyAudio(audio).catch(() => {});
            return;
          }
          this.handleDraftAudio(audio).catch(() => {});
          return;
        }
        this.ask(null, audio);
      },
      () => {
        if (this.constructor.guardBusySpeech) return;
        this.prepare?.();
      },
      this.rate,
    );
  }
  selectModel(intent) {
    if (intent === "desktop_task") return this.taskModel || this.model;
    return this.chatModel || this.model;
  }
  requestHeaders() {
    return {
      ...(this.constructor.headers || {}),
      ...(this.extraHeaders || {}),
    };
  }
  audio(data) {
    this.speech.push(data);
  }
  joinDraft(parts) {
    let out = "";
    for (const raw of parts) {
      const part = raw.trim();
      if (!part) continue;
      if (!out) {
        out = part;
        continue;
      }
      if (/[，,。！？!?;；：:、]$/.test(out)) out += part;
      else if (/[a-zA-Z0-9]$/.test(out) && /^[a-zA-Z0-9]/.test(part))
        out += " " + part;
      else out += "，" + part;
    }
    return out;
  }
  clearDraft() {
    clearTimeout(this.draftTimer);
    this.draftTimer = null;
    this.draftProbe?.abort();
    this.draftProbe = null;
    this.draftParts = [];
    this.draftPending = 0;
    this.draftQueue = Promise.resolve();
    this.draft?.("");
  }
  scheduleDraftFlush() {
    clearTimeout(this.draftTimer);
    this.draftTimer = null;
    if (!this.draftParts.length || this.draftPending > 0 || this.speech.active)
      return;
    const combined = this.joinDraft(this.draftParts);
    const silenceMs =
      this.draftSilenceMs ??
      (this.draftWaitMs ? this.draftWaitMs(combined) : null) ??
      this.constructor.draftSilenceMs ??
      450;
    const elapsed = Date.now() - this.lastSpeechEndAt;
    const wait = Math.max(0, silenceMs - elapsed);
    this.draftTimer = setTimeout(() => {
      this.draftTimer = null;
      if (
        !this.running &&
        this.draftParts.length &&
        this.draftPending === 0 &&
        !this.speech.active
      )
        this.flushDraft();
    }, wait);
  }
  flushDraft() {
    clearTimeout(this.draftTimer);
    this.draftTimer = null;
    const combined = this.joinDraft(this.draftParts);
    this.draftParts = [];
    this.draft?.("");
    this.activity?.("");
    if (!combined) return;
    this.traceClear?.();
    this.recordCommand?.("voice", combined);
    this.trace?.("🎙 语音：「" + combined + "」");
    const step = this.shortcuts.match(combined, this.language);
    if (step) {
      this.running = true;
      this.currentGoal = combined;
      const turn = new AbortController();
      this.turn = turn;
      Promise.resolve()
        .then(async () => {
          const result = await this.act(validate([step]), true);
          if (turn.signal.aborted) return;
          this.shortcuts.completed(step);
          this.done(result || "Done · " + combined);
        })
        .catch((e) => {
          if (!turn.signal.aborted) this.fail(e.message);
        })
        .finally(() => {
          if (this.turn === turn) {
            this.running = false;
            this.currentGoal = "";
          }
        });
      return;
    }
    this.ask(combined, null, true).catch((e) => this.fail(e.message));
  }
  async handleDraftAudio(audio) {
    if (!this.transcribe) return;
    this.lastSpeechEndAt = Date.now();
    clearTimeout(this.draftTimer);
    this.draftTimer = null;
    if (!this.draftProbe || this.draftProbe.signal.aborted)
      this.draftProbe = new AbortController();
    const signal = this.draftProbe.signal;
    this.draftPending++;
    this.activity?.(this.draftParts.length ? "识别补充片段…" : "正在识别语音…");
    let asrError = "";
    const asrTask = this.transcribe(audio, signal).catch((err) => {
      if (!signal.aborted) {
        asrError = err?.message || String(err || "语音识别失败");
      }
      return "";
    });
    this.draftQueue = this.draftQueue.then(async () => {
      let shouldSubmit = false;
      let cancelled = false;
      try {
        const heard = (await asrTask).trim();
        if (signal.aborted || this.running) return;
        if (asrError) {
          this.lastAsrError = asrError;
        } else if (heard) {
          this.lastAsrError = "";
          this.lastAsrText = heard;
        }
        const parsed = this.parseDraftSegment
          ? this.parseDraftSegment(heard, this.draftParts.length > 0)
          : { action: heard ? "append" : "ignore", text: heard };
        if (parsed.action === "cancel") {
          cancelled = true;
        } else if (parsed.action === "append" && parsed.text) {
          this.draftParts.push(parsed.text);
        } else if (parsed.action === "submit") {
          if (parsed.text) this.draftParts.push(parsed.text);
          shouldSubmit = this.draftParts.length > 0;
        }
      } finally {
        this.draftPending = Math.max(0, this.draftPending - 1);
      }
      if (signal.aborted || this.running) return;
      if (cancelled) {
        this.clearDraft();
        this.activity?.("已取消语音草稿");
        return;
      }
      if (shouldSubmit) {
        this.flushDraft();
        return;
      }
      if (this.draftParts.length) {
        this.draft?.(this.joinDraft(this.draftParts));
        this.activity?.("停顿片刻自动执行 · 说「执行」立即提交");
        this.scheduleDraftFlush();
      } else if (asrError) {
        this.trace?.("⚠️ 语音识别失败：" + asrError);
        this.activity?.("语音识别失败：" + asrError);
      } else if (this.draftPending === 0 && !this.speech.active) {
        this.draft?.("");
        this.activity?.("");
      }
    });
    await this.draftQueue;
  }
  runNextQueued() {
    if (this.closed || this.running || !this.taskQueue.length) return;
    const next = this.taskQueue.shift();
    if (!next) return;
    this.trace?.(
      "▶ 开始执行排队任务：「" +
        next +
        "」" +
        (this.taskQueue.length ? `（剩余 ${this.taskQueue.length} 项）` : ""),
    );
    this.recordCommand?.("voice", next);
    const shortcut = this.shortcuts.match(next, this.language);
    if (shortcut) {
      this.running = true;
      this.currentGoal = next;
      const turn = new AbortController();
      this.turn = turn;
      Promise.resolve()
        .then(async () => {
          const result = await this.act(validate([shortcut]), true);
          if (turn.signal.aborted) return;
          this.shortcuts.completed(shortcut);
          this.done(result || "Done · " + next);
        })
        .catch((e) => {
          if (!turn.signal.aborted) this.fail(e.message);
        })
        .finally(() => {
          if (this.turn === turn) {
            this.running = false;
            this.currentGoal = "";
            if (!turn.signal.aborted) this.runNextQueued();
          }
        });
      return;
    }
    this.ask(next, null, true).catch((e) => this.fail(e.message));
  }
  async handleBusyAudio(audio) {
    if (!this.transcribe) return;
    this.probe?.abort();
    const probe = new AbortController();
    this.probe = probe;
    try {
      const heard = await this.transcribe(audio, probe.signal);
      if (probe.signal.aborted || !heard) return;
      if (!this.running) {
        const parsed = this.parseDraftSegment
          ? this.parseDraftSegment(heard, false)
          : { action: "append", text: heard };
        if (parsed.action === "ignore" || parsed.action === "cancel") return;
        const clean = parsed.text || heard;
        if (!clean) return;
        this.traceClear?.();
        this.recordCommand?.("voice", clean);
        this.trace?.("🎙 语音：「" + clean + "」");
        await this.ask(clean, null, true);
        return;
      }
      const goal = this.currentGoal;
      const decision = this.classifyBusySpeech
        ? await this.classifyBusySpeech(heard, goal, probe.signal)
        : "IGNORE";
      if (probe.signal.aborted || !this.running) return;
      if (decision === "STOP") {
        this.taskQueue = [];
        this.trace?.("🛑 语音停止：「" + heard + "」");
        this.interrupt();
        this.done("已停止动作");
        return;
      }
      if (decision === "QUEUE") {
        this.taskQueue.push(heard);
        this.trace?.(
          `📋 已加入排队（第 ${this.taskQueue.length} 项）：「${heard}」`,
        );
        this.activity?.(`排队中：${this.taskQueue.length} 项`);
        return;
      }
      if (decision === "MERGE") {
        const combined = this.joinDraft([goal, heard]);
        this.trace?.("🔗 关联合入当前任务：「" + heard + "」");
        const preservedQueue = this.taskQueue;
        this.taskQueue = [];
        this.interrupt();
        this.taskQueue = preservedQueue;
        this.recordCommand?.("voice", combined);
        const mergedPrompt =
          `当前任务原本是「${goal}」（部分步骤可能已执行，请先观察最新屏幕），` +
          `用户刚刚补充了关联内容：「${heard}」。` +
          `请将前后合为同一条完整任务继续执行，不要重复已完成的操作。`;
        await this.ask(mergedPrompt, null, true, combined);
        return;
      }
      if (decision === "CONFLICT" || decision === "MODIFY") {
        this.trace?.("⚡ 指令冲突，停止前一条并切换：「" + heard + "」");
        const preservedQueue = this.taskQueue;
        this.taskQueue = [];
        this.interrupt();
        this.taskQueue = preservedQueue;
        this.recordCommand?.("voice", heard);
        const shortcut = this.shortcuts.match(heard, this.language);
        if (shortcut) {
          this.running = true;
          this.currentGoal = heard;
          const turn = new AbortController();
          this.turn = turn;
          try {
            const result = await this.act(validate([shortcut]), true);
            if (turn.signal.aborted) return;
            this.shortcuts.completed(shortcut);
            this.done(result || "Done · " + heard);
          } finally {
            if (this.turn === turn) {
              this.running = false;
              this.currentGoal = "";
              if (!turn.signal.aborted) this.runNextQueued();
            }
          }
          return;
        }
        const nextPrompt = goal
          ? `原任务是「${goal}」（已停止），用户刚刚下达了新的替代/修改指令：${heard}`
          : heard;
        await this.ask(nextPrompt, null, true, heard);
        return;
      }
      this.trace?.("💬 任务继续（忽略无关语音：「" + heard + "」）");
    } catch {
      // Never let a background voice probe disturb the active task.
    } finally {
      if (this.probe === probe) this.probe = null;
    }
  }
  async ask(text, audio, fromVoice = Boolean(audio), goalOverride = "") {
    this.clearDraft();
    this.turn?.abort();
    const label = this.constructor.label;
    const endpoint = this.endpoint || this.constructor.endpoint;
    const turn = new AbortController();
    this.turn = turn;
    this.running = true;
    this.currentGoal = goalOverride || (typeof text === "string" ? text : "");
    try {
      const spoken = fromVoice;
      if (audio && this.transcribe) {
        this.arm();
        if (this.constructor.guardBusySpeech) {
          this.activity?.("正在识别语音…");
        } else {
          this.traceClear?.();
          this.status(
            this.constructor.transcribeStatus || "Transcribing locally…",
          );
        }
        text = await this.transcribe(audio, turn.signal);
        if (turn.signal.aborted) return;
        if (this.constructor.guardBusySpeech) {
          const cleanText = typeof text === "string" ? text.trim() : "";
          const isIdleNoise =
            !cleanText ||
            cleanText.length <= 1 ||
            IDLE_NOISE_PATTERN.test(cleanText);
          let idleIntent = "IGNORE";
          if (!isIdleNoise) {
            const idleRoute = this.agent.classify(cleanText, {
              language: this.language,
            });
            if (
              idleRoute.intent === "chat" ||
              idleRoute.intent === "memory_recall"
            ) {
              idleIntent = "CHAT";
            } else {
              idleIntent = this.classifyBusySpeech
                ? await this.classifyBusySpeech(cleanText, "", turn.signal)
                : "MODIFY";
            }
          }
          if (turn.signal.aborted) return;
          if (idleIntent === "IGNORE" || idleIntent === "STOP") {
            this.activity?.("");
            return;
          }
          this.traceClear?.();
        } else if (!text) {
          return this.done("Listening…");
        }
        this.currentGoal = text;
        this.recordCommand?.("voice", text);
        this.trace?.("🎙 语音：「" + text + "」");
        const step = this.shortcuts.match(text, this.language);
        if (step) {
          const result = await this.act(validate([step]), true);
          if (turn.signal.aborted) return;
          this.shortcuts.completed(step);
          this.done(result || "Done · " + text);
          return;
        }
        audio = null;
      }
      const userText = typeof text === "string" ? text.trim() : "";
      if (userText && typeof this.scrollCollect === "function") {
        const collectedReply = await this.scrollCollect(userText, turn.signal);
        if (collectedReply !== null) {
          if (turn.signal.aborted) return;
          this.done(collectedReply);
          return;
        }
      }
      const prepared = this.agent.prepareTurn({
        text: userText,
        hasRawAudio: Boolean(audio),
        language: this.language,
        userPreferences: this.preferences,
        extraDesktopInstructions: this.constructor.extraInstructions || "",
        currentGoal: this.currentGoal,
      });
      const activeModel = this.selectModel(prepared.intent);

      // Conversational / memory recall path: no screen capture and no desktop tools.
      if (!prepared.needsScreen && !prepared.needsTools) {
        const messages = [
          { role: "system", content: prepared.systemPrompt },
          ...prepared.historyMessages,
          { role: "user", content: userText },
        ];
        this.status("Thinking…");
        let message;
        for (let attempt = 0; attempt < 3; attempt++) {
          const baseOptions = this.options?.(prepared.intent) || {};
          const requestOptions =
            attempt > 0 && baseOptions.thinking
              ? { ...baseOptions, thinking: { type: "disabled" } }
              : baseOptions;
          const res = await this.request(endpoint, {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.any([turn.signal, AbortSignal.timeout(90000)]),
            headers: {
              ...(this.key ? { Authorization: "Bearer " + this.key } : {}),
              "Content-Type": "application/json",
              ...this.requestHeaders(),
            },
            body: JSON.stringify({
              model: activeModel,
              messages,
              ...requestOptions,
            }),
          });
          if (!res.ok)
            throw Error(
              {
                401: "Check your " + label + " API key.",
                402: label + " needs more credits.",
                429: label + " rate limit reached. Try again shortly.",
              }[res.status] ||
                label +
                  " returned " +
                  res.status +
                  ". Check model availability.",
            );
          message = (await res.json()).choices?.[0]?.message;
          if (turn.signal.aborted) return;
          if (!message) throw Error("No response from " + label + ".");
          if (typeof message.content === "string" && message.content.trim()) {
            break;
          }
          if (attempt < 2) {
            this.trace?.("⏳ 正在重试连接模型…");
          }
        }
        if (typeof message?.content !== "string" || !message.content.trim()) {
          throw Error("No answer from this model.");
        }
        this.agent.recordTurn({
          userText,
          assistantText: message.content,
          intent: prepared.intent,
          toolUsed: false,
        });
        this.history = this.agent.getHistory();
        this.done(message.content);
        if (spoken && this.synthesize)
          this.synthesize(message.content, turn.signal).catch(() => {});
        return;
      }

      const messages = [
        {
          role: "system",
          content: prepared.systemPrompt,
        },
        ...prepared.historyMessages,
      ];
      const prompt = audio
        ? {
            type: "input_audio",
            input_audio: { format: "wav", data: audio.split(",")[1] },
          }
        : { type: "text", text };
      let toolErrors = 0;
      const maxToolErrors = this.constructor.maxToolErrors ?? 3;
      let actionRounds = 0;
      let waitRounds = 0;
      let consecutiveWaits = 0;
      let lastClickKey = "";
      let repeatClickCount = 0;
      let lastStepSig = "";
      let repeatStepCount = 0;
      let lastActionSummary = "";
      let consecutiveStuck = 0;
      const maxActionRounds = this.constructor.maxActionRounds ?? 25;
      const maxWaitRounds = this.constructor.maxWaitRounds ?? 60;
      const waitBackoff = [0.5, 1.5, 3, 5];
      for (
        let i = 0;
        actionRounds < maxActionRounds && waitRounds < maxWaitRounds;
        i++
      ) {
        this.arm();
        this.status(i ? "正在观察界面变化…" : "正在查看当前屏幕…");
        if (!i) this.trace?.("👀 正在查看当前屏幕…");
        const [url, frontApp, displayInfo] = await Promise.all([
          this.frame(),
          this.activeApp
            ? Promise.resolve()
                .then(() => this.activeApp())
                .catch(() => "")
            : "",
          this.screenContext
            ? Promise.resolve()
                .then(() => this.screenContext())
                .catch(() => "")
            : "",
        ]);
        if (turn.signal.aborted) return;
        const metaLines = [];
        if (frontApp) metaLines.push(`Active frontmost app: ${frontApp}`);
        if (displayInfo) metaLines.push(displayInfo);
        if (i === 0 && text && isComplexDesktopTask(text)) {
          const plan = await this.planDesktopTask({
            endpoint,
            model: activeModel,
            goal: text,
            frameUrl: url,
            metaLines,
            signal: turn.signal,
          }).catch(() => "");
          if (turn.signal.aborted) return;
          if (plan) {
            this.trace?.("📋 执行计划：\n" + plan);
            metaLines.push("Execution plan (follow step by step):\n" + plan);
          }
        }
        const geminiKey = this.getGeminiKey?.() || "";
        if (geminiKey) {
          const assessment = await assessStepProgressWithDecision2({
            apiKey: geminiKey,
            goal: text || "spoken command",
            lastAction: lastActionSummary,
            frameUrl: url,
            request: this.request,
            signal: turn.signal,
          }).catch((e) => ({
            ok: false,
            error: e?.message || "Request failed",
          }));
          if (turn.signal.aborted) return;
          if (assessment?.ok) {
            this.trace?.(
              `🧠 Decision 2：${assessment.goalStatus || "CONTINUE"} / ${assessment.nextAction || "UI_CLICK"}`,
            );
            if (assessment.goalStatus === "STUCK") consecutiveStuck++;
            else consecutiveStuck = 0;
            metaLines.push(
              `[Decision 2 评估：状态=${assessment.goalStatus || "CONTINUE"}，建议动作=${assessment.nextAction || "UI_CLICK"}]`,
            );
            if (consecutiveStuck >= 2) {
              metaLines.push(
                "[系统提示：快速评估显示连续两轮未推进，请更换操作方式（快捷键/内置动作/切换目标）或向用户说明卡点。]",
              );
            }
          } else if (assessment?.error) {
            this.trace?.(`⚠️ Decision 2 未生效：${assessment.error}`);
          }
        }
        const content = [
          i
            ? {
                type: "text",
                text: metaLines.length
                  ? `Updated screen after your actions. ${metaLines.join("\n")}`
                  : "Updated screen after your actions.",
              }
            : prompt,
          ...(i === 0 && metaLines.length
            ? [{ type: "text", text: metaLines.join("\n") }]
            : []),
          { type: "image_url", image_url: { url } },
        ];
        messages.push({ role: "user", content });
        this.status("Thinking…");
        let message;
        for (let attempt = 0; attempt < 3; attempt++) {
          const baseOptions = this.options?.(prepared.intent) || {};
          const requestOptions =
            attempt > 0 && baseOptions.thinking
              ? { ...baseOptions, thinking: { type: "disabled" } }
              : baseOptions;
          const res = await this.request(endpoint, {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.any([turn.signal, AbortSignal.timeout(90000)]),
            headers: {
              ...(this.key ? { Authorization: "Bearer " + this.key } : {}),
              "Content-Type": "application/json",
              ...this.requestHeaders(),
            },
            body: JSON.stringify({
              model: activeModel,
              messages,
              tools: [
                {
                  type: "function",
                  function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                  },
                },
              ],
              ...requestOptions,
            }),
          });
          if (!res.ok)
            throw Error(
              {
                401: "Check your " + label + " API key.",
                402: label + " needs more credits.",
                429: label + " rate limit reached. Try again shortly.",
              }[res.status] ||
                label +
                  " returned " +
                  res.status +
                  ". Check model availability.",
            );
          message = (await res.json()).choices?.[0]?.message;
          if (turn.signal.aborted) return;
          if (!message) throw Error("No response from " + label + ".");
          if (
            message.tool_calls?.length ||
            (typeof message.content === "string" && message.content.trim())
          ) {
            break;
          }
          if (attempt < 2) {
            this.trace?.("⏳ 正在重试连接模型…");
          }
        }
        if (!message.tool_calls?.length) {
          if (typeof message.content !== "string" || !message.content.trim())
            throw Error("No answer from this model.");
          this.agent.recordTurn({
            userText,
            assistantText: message.content,
            intent: "desktop_task",
            toolUsed: actionRounds > 0,
          });
          this.history = this.agent.getHistory();
          this.done(message.content);
          if (spoken && this.synthesize)
            this.synthesize(message.content, turn.signal).catch(() => {});
          return;
        }
        const calls = message.tool_calls;
        if (
          (!this.constructor.retryValidation && calls.length !== 1) ||
          !calls.every((c) => c?.id && c.function?.name === tool.name)
        )
          throw Error("Unsupported tool request.");
        const toolReplies = [];
        let roundHadAction = false;
        for (const call of calls) {
          let steps;
          let doing = "";
          let nextNote = "";
          try {
            const parsed = JSON.parse(call.function.arguments || "{}");
            doing = typeof parsed.doing === "string" ? parsed.doing.trim() : "";
            nextNote =
              typeof parsed.next === "string" ? parsed.next.trim() : "";
            steps = validate(
              this.normalizeSteps
                ? this.normalizeSteps(parsed.steps)
                : parsed.steps,
            );
          } catch (err) {
            if (++toolErrors >= maxToolErrors) throw err;
            this.trace?.("⚠️ 参数修正重试：" + err.message);
            toolReplies.push({
              role: "tool",
              tool_call_id: call.id,
              content: formatToolErrorReply(err.message, "validation"),
            });
            continue;
          }
          const pureWait = steps.every((s) => s.action === "wait");
          if (pureWait) {
            const backoff =
              waitBackoff[Math.min(consecutiveWaits, waitBackoff.length - 1)];
            consecutiveWaits++;
            steps = steps.map((s) => ({
              ...s,
              seconds: Math.min(15, Math.max(Number(s.seconds) || 0, backoff)),
            }));
          } else {
            roundHadAction = true;
            consecutiveWaits = 0;
          }
          let repeatHint = "";
          const clickStep =
            steps.length === 1 &&
            ["click", "double_click", "right_click"].includes(
              steps[0].action,
            ) &&
            steps[0].x != null &&
            steps[0].y != null
              ? steps[0]
              : null;
          if (clickStep) {
            const key = `${clickStep.action}:${Math.round(clickStep.x / 15)}:${Math.round(clickStep.y / 15)}`;
            if (key === lastClickKey) repeatClickCount++;
            else {
              lastClickKey = key;
              repeatClickCount = 0;
            }
            if (repeatClickCount >= 4) {
              throw Error(
                "检测到连续多次重复点击同一位置仍无进展，已自动停止以避免死循环。",
              );
            }
            if (repeatClickCount >= 2) {
              repeatHint = `\n[提示：你已连续 ${repeatClickCount + 1} 次点击 (${Math.round(clickStep.x)}, ${Math.round(clickStep.y)}) 附近。若界面无变化，请勿继续重复点击同一位置，改用快捷键（如 enter/escape/primary+q）、open/quit 动作或其他目标。]`;
            }
          } else if (!pureWait) {
            lastClickKey = "";
            repeatClickCount = 0;
          }
          if (!pureWait) {
            const sig = JSON.stringify(steps);
            if (sig === lastStepSig) repeatStepCount++;
            else {
              lastStepSig = sig;
              repeatStepCount = 0;
            }
            if (repeatStepCount >= 4) {
              throw Error(
                "检测到连续重复相同操作仍无进展，已自动停止以避免兜圈。",
              );
            }
            if (!repeatHint && repeatStepCount >= 2) {
              repeatHint =
                "\n[提示：你已连续执行相同的操作多次，若界面仍未推进，请换一种方法或直接向用户说明情况并询问下一步。]";
            }
          }
          if (doing) {
            this.status(doing);
            this.trace?.("正在做：" + doing);
          }
          if (nextNote) {
            this.trace?.("接下来：" + nextNote);
          }
          let result;
          try {
            result = await this.act(steps, false, Boolean(doing));
          } catch (err) {
            if (turn.signal.aborted) return;
            if (isFatalActionError(err, turn.signal)) throw err;
            if (++toolErrors >= maxToolErrors) throw err;
            this.trace?.("⚠️ 操作修正重试：" + err.message);
            toolReplies.push({
              role: "tool",
              tool_call_id: call.id,
              content: formatToolErrorReply(err.message, "execution"),
            });
            continue;
          }
          if (turn.signal.aborted) return;
          lastActionSummary = doing || steps.map((s) => s.action).join(", ");
          toolReplies.push({
            role: "tool",
            tool_call_id: call.id,
            content: (result || "Executed") + repeatHint,
          });
        }
        if (roundHadAction) actionRounds++;
        else waitRounds++;
        content.pop();
        messages.push(message, ...toolReplies);
      }
      this.agent.recordTurn({
        userText,
        assistantText:
          "任务已执行多步但尚未彻底完成，等待用户说「继续」后接着处理。",
        intent: "desktop_task",
        toolUsed: true,
        taskFailed: true,
      });
      this.history = this.agent.getHistory();
      throw Error("已连续执行多步，已暂停。如需继续请直接说「继续」。");
    } catch (e) {
      if (!turn.signal.aborted) this.fail(e.message);
    } finally {
      if (this.turn === turn) {
        this.running = false;
        this.currentGoal = "";
        if (!turn.signal.aborted && !this.closed && this.taskQueue.length)
          setTimeout(() => this.runNextQueued(), 0);
      }
    }
  }
  interrupt() {
    this.clearDraft();
    this.taskQueue = [];
    this.turn?.abort();
    this.probe?.abort();
    this.running = false;
    this.currentGoal = "";
    this.speech.reset();
    this.stopPlay?.();
    this.cancel();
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
  async synthesize(text, signal) {
    if (!this.speak || !text?.trim()) return;
    this.lastSpokenReply = text;
    this.lastSpokenAt = Date.now();
    return this.speak(text, signal);
  }
  close() {
    this.closed = true;
    this.clearDraft();
    this.taskQueue = [];
    this.turn?.abort();
    this.probe?.abort();
    this.running = false;
    this.currentGoal = "";
    this.speech.reset();
    this.stopPlay?.();
  }
  async planDesktopTask({
    endpoint,
    model,
    goal,
    frameUrl,
    metaLines = [],
    signal,
  }) {
    this.status("正在规划执行步骤…");
    const res = await this.request(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      headers: {
        ...(this.key ? { Authorization: "Bearer " + this.key } : {}),
        "Content-Type": "application/json",
        ...this.requestHeaders(),
      },
      body: JSON.stringify({
        model,
        max_tokens: 220,
        messages: [
          {
            role: "system",
            content:
              "你是桌面任务规划器。根据当前屏幕和用户目标，输出 3 到 5 步简洁的中文执行计划（每步一行，以 1. 2. 3. 开头，不调用工具，不输出坐标或废话）。",
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text:
                  `任务目标：${goal}` +
                  (metaLines.length ? `\n${metaLines.join("\n")}` : ""),
              },
              ...(frameUrl
                ? [{ type: "image_url", image_url: { url: frameUrl } }]
                : []),
            ],
          },
        ],
      }),
    });
    if (!res.ok) return "";
    const content = (await res.json()).choices?.[0]?.message?.content;
    return typeof content === "string" ? content.trim() : "";
  }
  fail(message) {
    this.close();
    this.error(message);
  }
}
module.exports = ChatCompletions;
