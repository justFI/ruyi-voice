const WebSocket = require("ws");
const { isDeepStrictEqual } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const { validate, local } = require("./commands");
const { readLabel } = require("./pointing");
const { isLoud } = require("./speech");
const { google, router } = require("./gemini-wire");
const { liveModels } = require("./providers");
const { assessStepProgressWithDecision2 } = require("./gemini-decision");
const { formatProfileForPrompt } = require("./memory/profile");
const { formatEmotionHint } = require("./agent/emotion");
const {
  formatMemoriesBlock,
  formatSummaryBlock,
} = require("./agent/context-builder");

const jpeg = "data:image/jpeg;base64,";
const frameInterval = 1000;
// Google can split a word as easily as it splits two words. Only restore
// a space at a transcript boundary if the visible text for this same turn
// agrees character for character. Never use it to interpret a command.
const spacingLimit = 16384;
function restoreSpacedReply({ reply, written, splits }) {
  if (!written || !splits?.size || written.length <= reply.length) return reply;
  let at = 0;
  for (let i = 0; i < written.length; i++) {
    if (written[i] === reply[at]) at++;
    else if (written[i] !== " " || written[i - 1] === " " || !splits.has(at))
      return reply;
  }
  return at === reply.length ? written : reply;
}

function describeStep(step) {
  if (!step || typeof step !== "object") return "执行桌面操作";
  switch (step.action) {
    case "open":
      return step.text ? `打开 ${step.text}` : "打开应用";
    case "quit":
      return step.text ? `关闭 ${step.text}` : "关闭应用";
    case "click":
      return "点击屏幕目标";
    case "double_click":
      return "双击屏幕目标";
    case "right_click":
      return "右键点击目标";
    case "move":
      return "移动光标";
    case "drag":
      return "滑动/拖拽屏幕";
    case "scroll":
      return Number(step.dy) < 0 ? "向上滚动页面" : "向下滚动页面";
    case "type":
      return "输入文字";
    case "press":
      return step.text ? `按下快捷键 ${step.text}` : "按下按键";
    case "wait":
      return "等待界面响应";
    case "switch_display":
      return step.text ? `切换到屏幕 ${step.text}` : "切换显示器";
    case "tidy_desktop":
      return "整理桌面图标";
    case "close_chrome_tabs":
      return "清理浏览器标签页";
    case "label":
    case "box":
    case "line":
      return step.text ? `标记「${step.text}」` : "标记屏幕位置";
    case "copy_region":
      return "复制屏幕区域";
    case "record":
      return "录制屏幕";
    default:
      return "执行桌面操作";
  }
}

function describeSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) return "执行桌面操作";
  const unique = [];
  for (const step of steps) {
    const label = describeStep(step);
    if (!unique.includes(label)) unique.push(label);
    if (unique.length >= 2) break;
  }
  return unique.join("，");
}

function summarizeSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) return "";
  return steps
    .map((s) => {
      if (s.action === "scroll") return `scroll(${s.dy})`;
      if (s.text) return `${s.action}(${String(s.text).slice(0, 30)})`;
      if (s.x != null && s.y != null) return `${s.action}(${s.x},${s.y})`;
      return s.action;
    })
    .join("; ");
}

function mergeTranscript(prev, chunk) {
  const next = typeof chunk === "string" ? chunk.trim() : "";
  if (!next) return prev || "";
  if (!prev) return next;
  if (next.startsWith(prev)) return next;
  if (prev.endsWith(next)) return prev;
  const joiner =
    /[a-zA-Z0-9]$/.test(prev) && /^[a-zA-Z0-9]/.test(next) ? " " : "";
  return prev + joiner + next;
}

// One capture at a time. Skip unchanged background frames.
// A tool result must never be paired with a frame taken before the action.
class ScreenStream {
  constructor(frame, send, error) {
    this.frame = frame;
    this.send = send;
    this.error = error;
    this.lastSent = -Infinity;
    this.controller = new AbortController();
  }
  close() {
    clearTimeout(this.timer);
    this.controller.abort();
    this.previous = null;
  }
  async update(inline = false) {
    const { signal } = this.controller;
    while (this.reading) await this.reading;
    if (signal.aborted) return;
    clearTimeout(this.timer);
    this.reading = this.capture(signal, inline);
    try {
      return await this.reading;
    } finally {
      this.reading = null;
      if (!signal.aborted && this.continuous)
        this.timer = setTimeout(
          () => this.update().catch(this.error),
          frameInterval,
        );
    }
  }
  async capture(signal, inline) {
    let frame = await this.frame(this.continuous);
    // Gemini's ordered content and tool responses accept an inline image.
    // This keeps a new observation tied to the exact request that needs it.
    if (inline && !signal.aborted) {
      if (!frame?.startsWith(jpeg))
        throw Error("Missing Gemini Live screen frame.");
      this.previous = frame;
      return frame.slice(jpeg.length);
    }
    if (signal.aborted || !frame || this.previous === frame) return;
    const wait = this.lastSent + frameInterval - performance.now();
    if (wait > 0) {
      // A just-completed action may still have the same view. In that case
      // we already returned above, without holding up the tool response.
      await delay(Math.ceil(wait), null, { signal }).catch(() => {});
      if (signal.aborted) return;
      frame = await this.frame(this.continuous);
    }
    if (signal.aborted || !frame || this.previous === frame) return;
    if (!frame.startsWith(jpeg))
      throw Error("Gemini Live needs a JPEG screen frame.");
    this.send(frame.slice(jpeg.length));
    this.lastSent = performance.now();
    this.previous = frame;
  }
}

class Gemini {
  constructor(key, callbacks, Socket = WebSocket) {
    Object.assign(this, callbacks);
    this.Socket = Socket;
    this.direct = this.provider === "gemini";
    if (!liveModels[this.provider]?.includes(this.model))
      throw Error("Choose a Gemini Live model in Settings.");
    if (
      !key ||
      (!this.direct && !key.startsWith("sk-or-")) ||
      (this.direct && key.startsWith("sk-"))
    )
      throw Error(
        this.direct
          ? "Add a Google Gemini API key in Settings."
          : "Add an OpenRouter API key in Settings.",
      );
    this.wire = (this.direct ? google : router)(
      key,
      this.model,
      this.preferences,
    );
    this.request ??= fetch;
    this.rate = this.wire.rate;
    this.seen = new Set();
  }
  buildSessionContext() {
    if (!this.agent) return "";
    const parts = [];
    try {
      const profileText = formatProfileForPrompt(
        this.agent.getProfile(),
        "chat",
      );
      if (profileText) parts.push(profileText);
      const memories = (this.agent.getMemories?.() || []).slice(0, 10);
      const memBlock = formatMemoriesBlock(memories, "chat");
      if (memBlock) parts.push(memBlock);
      const summaryBlock = formatSummaryBlock(this.agent.getSummary?.() || "");
      if (summaryBlock) parts.push(summaryBlock);
      const recent = (this.agent.getHistory?.() || []).slice(-6);
      if (recent.length) {
        const lines = recent
          .filter((m) => m && typeof m.content === "string" && m.content.trim())
          .map(
            (m) =>
              `${m.role === "user" ? "用户" : "Ruyi"}：${m.content.trim().slice(0, 180)}`,
          );
        if (lines.length) {
          parts.push("最近对话记录（自然衔接即可）：\n" + lines.join("\n"));
        }
      }
      const emotionHint = formatEmotionHint(this.agent.getEmotion?.(), "chat");
      if (emotionHint) parts.push(emotionHint);
    } catch {
      // Never block live connection on optional memory formatting.
    }
    return parts.join("\n\n");
  }
  ensureVoiceRecorded(turn) {
    if (!turn || turn.commandRecorded || !turn.userText) return;
    turn.commandRecorded = true;
    this.traceClear?.();
    this.recordCommand?.("voice", turn.userText);
    this.trace?.("🎙 语音：「" + turn.userText + "」");
  }
  recordTurn(turn, reply, taskFailed = false) {
    if (!this.agent || !turn || turn.recorded) return;
    const userText = (turn.userText || "").trim();
    const assistantText = (reply || "").trim();
    if (!userText && !assistantText) return;
    turn.recorded = true;
    try {
      this.agent.recordTurn({
        userText,
        assistantText,
        intent: turn.rounds > 0 ? "desktop_task" : turn.intent || "chat",
        toolUsed: turn.rounds > 0,
        taskFailed,
      });
    } catch {
      // Ignore memory persistence errors so live replies always complete.
    }
  }
  async voiceReady() {
    await this.connect();
  }
  connect() {
    if (this.closed) return Promise.resolve();
    return (this.connection ??= this.open());
  }
  open(retry = true) {
    return new Promise((resolve, reject) => {
      const { url, headers } = this.wire;
      const ws = (this.ws = new this.Socket(url, {
        headers,
        perMessageDeflate: false,
        handshakeTimeout: 10000,
      }));
      const current = () => !this.closed && ws === this.ws;
      const fail = (message) => {
        if (!current()) return;
        if (this.ready) this.fail(message);
        else {
          reject(Error(message));
          this.disconnect();
        }
      };
      const setup = () =>
        this.send(this.wire.setup(this.handle, this.buildSessionContext()));
      this.finishConnect = resolve;
      this.timeout = setTimeout(
        () => fail("Gemini Live connection timed out."),
        15000,
      );
      ws.on("open", () => {
        if (current() && this.direct) setup();
      });
      ws.on("error", () =>
        fail("Gemini Live connection failed. Check your network and API key."),
      );
      ws.on("unexpected-response", (_, res) => {
        res.resume();
        if (!current()) return;
        if (retry && res.statusCode === 503) {
          // No session was established, so no input or action is replayed.
          this.finishConnect = null;
          this.disconnect();
          const retrying = delay(400).then(() =>
            this.closed || this.connection !== retrying
              ? undefined
              : this.open(false),
          );
          this.connection = retrying;
          resolve(retrying);
          return;
        }
        fail(
          {
            401: "Check your Gemini Live provider key.",
            402: "OpenRouter needs more credits.",
            403: "Check your API key and access to this Live model.",
            429: "Gemini Live rate limit reached. Try again shortly.",
            503: "Gemini Live is temporarily unavailable. Try again shortly.",
          }[res.statusCode] ||
            "Gemini Live refused the connection (" + res.statusCode + ").",
        );
      });
      ws.on("close", (code) =>
        fail(
          code === 1008 || code === 1007
            ? "Check your API key and access to " + this.model + "."
            : "Gemini Live disconnected. Start again to reconnect.",
        ),
      );
      ws.on("message", (data) => {
        if (!current()) return;
        let event;
        try {
          event = this.wire.read(JSON.parse(data));
        } catch {
          return fail("Invalid Gemini Live message.");
        }
        if (event.error)
          return fail(
            "Gemini Live request failed. Check model access and quota.",
          );
        if (event.setup) return setup();
        if (event.ready && !this.ready) {
          clearTimeout(this.timeout);
          this.ready = true;
          this.finishConnect = null;
          this.screen = new ScreenStream(
            this.frame,
            (data) => this.send(this.wire.image(data)),
            (e) => fail(e.message),
          );
          if (this.streaming) this.startVideo();
          resolve();
          return;
        }
        if (this.ready) this.receive(event).catch((e) => fail(e.message));
      });
    });
  }
  send(message) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(message));
  }
  startVideo() {
    const screen = this.screen;
    screen.continuous = true;
    screen.update().catch((e) => {
      if (screen === this.screen) this.fail(e.message);
    });
  }
  audio(bytes) {
    if (this.closed || !this.ready) return;
    const data = Buffer.from(bytes);
    if (data.length !== this.rate / 25) return;
    if (!this.streaming) {
      this.streaming = true;
      this.startVideo();
    }
    // Bound the backlog on a slow uplink. Acting on seconds-old input is unsafe.
    if (this.ws.bufferedAmount > 1024 * 1024)
      return this.fail("Gemini Live upload stalled. Check your connection.");
    this.send(this.wire.audio(data.toString("base64")));
    // OpenRouter can deliver speech_stopped without a speech_started event.
    // Cancel a running batch locally while the provider detects the new turn.
    if (!this.direct && this.turn) {
      this.loud = isLoud(data) ? this.loud + 1 : 0;
      if (this.loud >= 4) this.barge();
    }
  }
  begin() {
    this.turn?.controller.abort();
    const turn = (this.turn = {
      rounds: 0,
      reply: "",
      userText: "",
      intent: "desktop_task",
      lastActionSummary: "",
      consecutiveStuck: 0,
      lastClickKey: "",
      repeatClickCount: 0,
      scrollStreak: 0,
      toolErrors: 0,
      recorded: false,
      commandRecorded: false,
      controller: new AbortController(),
    });
    this.loud = 0;
    this.arm();
    this.prepare?.();
    this.status("Thinking…");
    this.deadline(turn);
    return turn;
  }
  deadline(turn) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.turn === turn)
        this.fail("Gemini Live timed out. Start again to retry.");
    }, 30000);
  }
  async ask(text) {
    const turn = this.begin();
    const cleanText = typeof text === "string" ? text.trim() : "";
    turn.userText = cleanText;
    turn.commandRecorded = true;
    if (this.agent && cleanText) {
      try {
        turn.intent = this.agent.classify(cleanText, {
          language: this.language,
        }).intent;
      } catch {}
    }
    await this.connect();
    if (this.turn !== turn) return;
    this.trace?.("👀 正在查看当前屏幕…");
    const [data, frontApp, displayInfo] = await Promise.all([
      this.screen.update(this.direct),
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
    if (this.turn !== turn) return;
    if (!this.screen.previous?.startsWith(jpeg))
      throw Error("Gemini Live needs a JPEG screen frame.");
    this.expect(turn, text);
    let payloadText = text;
    if (this.agent && cleanText) {
      const contextNotes = [];
      if (frontApp) contextNotes.push(`Active frontmost app: ${frontApp}`);
      if (displayInfo) contextNotes.push(displayInfo);
      try {
        const recalled = this.agent.store?.retrieve?.(cleanText, {
          intent: turn.intent || "desktop_task",
        });
        const memBlock = formatMemoriesBlock(
          recalled,
          turn.intent || "desktop_task",
        );
        if (memBlock) contextNotes.push(memBlock);
      } catch {}
      if (contextNotes.length) {
        payloadText = `${text}\n\n[上下文参考]\n${contextNotes.join("\n")}`;
      }
    }
    for (const message of this.wire.text(payloadText, data)) this.send(message);
  }
  // Only constrain the next tool call. A transcript never triggers input by itself.
  expect(turn, raw) {
    if (turn.rounds || typeof raw !== "string") return;
    const text = raw
      .trim()
      .replace(/[.!?]+$/, "")
      .trim();
    const step = local(text, this.language);
    turn.builtin =
      step?.action === "scroll" || /^press space$/i.test(text) ? step : null;
    turn.target = /^(?:point (?:at|to)|highlight) (?:the )?(.{1,120})$/i.exec(
      text,
    )?.[1];
    if (turn.target && this.screen?.previous) {
      turn.reading = this.findLabel(
        this.screen.previous,
        turn.target,
        turn.controller.signal,
      );
    }
  }
  findLabel(frame, text, signal) {
    return readLabel(frame, text, signal);
  }
  async receive(e) {
    if (e.resume) this.handle = e.resume.resumable ? e.resume.newHandle : null;
    if (e.renew) {
      this.renew = true;
      return this.renewIfIdle();
    }
    if (e.cost != null) this.cost?.(e.cost);
    if (e.started) this.speaking = true;
    if (
      e.started ||
      e.interrupted ||
      e.cancelled?.some((id) => this.turn?.pending?.has(id))
    ) {
      this.barge();
      return;
    }
    if (e.spoken && this.streaming) {
      this.speaking = false;
      if (!this.turn) this.begin();
    }
    const turn = this.turn;
    // Never let a frame, a greeting or a late response initiate desktop input.
    if (!turn) return;
    if (e.transcript && this.streaming) {
      turn.userText = mergeTranscript(turn.userText, e.transcript);
      if (this.agent && turn.userText) {
        try {
          turn.intent = this.agent.classify(turn.userText, {
            language: this.language,
          }).intent;
        } catch {}
      }
      this.expect(turn, turn.userText);
    }
    if (e.visible && turn.written !== null) {
      const text = (turn.written ?? "") + e.visible;
      turn.written = text.length <= spacingLimit ? text : null;
    }
    if (e.delta) {
      if (this.direct && turn.reply && turn.reply.length < spacingLimit)
        (turn.splits ??= new Set()).add(turn.reply.length);
      turn.reply += e.delta;
      this.status(turn.reply);
      // Audio playback can outlast the transcript by more than a second.
      if (!turn.previewed && !turn.rounds && turn.reply.trim()) {
        turn.previewed = true;
        this.preview?.(turn.reply);
      }
      this.deadline(turn);
    }
    if (e.calls?.length) return this.execute(turn, e.calls);
    if (e.done) {
      // Native NON_BLOCKING tools close the originating model turn before
      // generating a follow-up. The router folds the calls into response.done.
      if (turn.toolTurn) {
        turn.toolTurn = false;
        return;
      }
      if (turn.pending) return;
      if (this.streaming && turn.userText) this.ensureVoiceRecorded(turn);
      if (
        turn.rounds === 0 &&
        turn.userText &&
        typeof this.scrollCollect === "function"
      ) {
        const userRequest = turn.userText;
        const collectedCheck = this.tryMatchScrollCollect?.(userRequest);
        if (collectedCheck) {
          this.stopPlay?.();
          turn.controller.abort();
          this.turn = null;
          clearTimeout(this.timer);
          void this.scrollCollect(userRequest)
            .then((summary) => {
              if (summary !== null) this.done(summary);
            })
            .catch((err) => {
              if (!/Cancelled/i.test(err?.message || "")) {
                this.done(err?.message || "滚动总结已停止");
              }
            });
          return;
        }
      }
      const finalReply = restoreSpacedReply(turn).trim() || "Done";
      this.recordTurn(turn, finalReply, false);
      turn.controller.abort();
      this.turn = null;
      clearTimeout(this.timer);
      this.done(finalReply);
      this.renewIfIdle();
    }
  }
  renewIfIdle() {
    if (!this.renew || this.turn || this.speaking || this.closed) return;
    this.renew = false;
    this.disconnect();
    this.connect().catch((err) => this.fail(err.message));
  }
  async execute(turn, calls) {
    if (calls.every((c) => this.seen.has(c.id))) return;
    const single = !!(turn.builtin || turn.target);
    if (single && turn.pending) return;
    if (turn.pending || turn.rounds + calls.length > 20)
      throw Error("Paused. Ask to continue.");
    if (this.streaming && turn.userText) this.ensureVoiceRecorded(turn);
    const ids = new Set();
    const callMeta = [];
    const batches = [];
    const validationErrors = [];
    for (const c of calls) {
      if (
        c.name !== "desktop" ||
        typeof c.id !== "string" ||
        !c.id ||
        ids.has(c.id) ||
        this.seen.has(c.id)
      ) {
        throw Error("Invalid Gemini Live tool call.");
      }
      ids.add(c.id);
      callMeta.push({
        doing: typeof c.args?.doing === "string" ? c.args.doing.trim() : "",
        next: typeof c.args?.next === "string" ? c.args.next.trim() : "",
      });
      try {
        batches.push(validate(c.args?.steps));
      } catch (err) {
        validationErrors.push({ id: c.id, message: err.message });
      }
    }
    if (validationErrors.length) {
      if (calls.length > 1) {
        throw Error(validationErrors[0].message);
      }
      turn.toolErrors++;
      if (turn.toolErrors >= 3) {
        throw Error(validationErrors[0].message);
      }
      for (const id of ids) this.seen.add(id);
      turn.toolTurn = this.direct;
      const errMsg = validationErrors[0].message;
      this.trace?.("⚠️ 参数修正重试：" + errMsg);
      const hint =
        `Invalid desktop step (${errMsg}). ` +
        (errMsg === "Unsupported app"
          ? "The 'open' and 'quit' actions only support listed macOS apps—NOT apps inside iPhone Mirroring or phone screens. For iPhone Mirroring, use 'press' with primary+1 (Home Screen), primary+2 (App Switcher), or primary+3 (Spotlight search), or use 'drag'/'click'."
          : "Use valid coordinates (0..1000) for x,y (and toX,toY for 'drag'), and verify required fields like 'text' or 'dy'.") +
        " Fix the arguments and retry.";
      const errResults = validationErrors.map((e) => ({
        id: e.id,
        name: "desktop",
        response: { output: hint },
      }));
      this.deadline(turn);
      for (const message of this.wire.results(
        errResults,
        this.direct && this.screen?.previous?.startsWith(jpeg)
          ? this.screen.previous.slice(jpeg.length)
          : null,
      ))
        this.send(message);
      return;
    }
    turn.toolErrors = 0;
    if (!this.screen.previous)
      throw Error("Waiting for a screen image. Retry your request.");
    if (single) {
      const first = batches[0][0];
      if (turn.builtin) {
        if (first.action !== turn.builtin.action)
          throw Error("Action did not match the spoken command.");
        batches[0] = validate([turn.builtin]);
      } else if (!["label", "box"].includes(first.action)) {
        throw Error("A pointing request can only draw a marker.");
      } else batches[0] = [first];
    }
    // Live providers can retry an action with a new call ID before the
    // updated screen arrives. Don't apply an identical input twice.
    const repeat =
      batches.flat().some((s) => s.action !== "wait") &&
      isDeepStrictEqual(turn.previous, batches);
    if (repeat && turn.skipped) {
      const pausedMsg = "Paused a repeated action. Ask to continue.";
      this.trace?.("⏸ 已暂停重复操作");
      this.recordTurn(turn, pausedMsg, true);
      this.turn = null;
      clearTimeout(this.timer);
      this.done(pausedMsg);
      this.renewIfIdle();
      return;
    }
    turn.previous = batches;
    turn.skipped = repeat;
    turn.pending = ids;
    turn.toolTurn = this.direct;
    turn.rounds += calls.length;
    for (const id of ids) this.seen.add(id);
    const results = [];
    const executedSteps = [];
    try {
      for (const [i, steps] of batches.entries()) {
        const skip = repeat || (i > 0 && single);
        let input = steps;
        if (!skip && turn.target && turn.reading) {
          const point = await turn.reading;
          if (this.turn !== turn) return;
          if (point)
            input = validate([
              { action: "label", text: turn.target, ...point },
            ]);
        }
        let loopHint = "";
        if (!skip) {
          const meta = callMeta[i] || {};
          this.trace?.("正在做：" + (meta.doing || describeSteps(input)));
          if (meta.next) this.trace?.("下一步：" + meta.next);

          const clickStep =
            input.length === 1 &&
            ["click", "double_click", "right_click"].includes(
              input[0].action,
            ) &&
            input[0].x != null &&
            input[0].y != null
              ? input[0]
              : null;
          if (clickStep) {
            const key = `${clickStep.action}:${Math.round(clickStep.x / 15)}:${Math.round(clickStep.y / 15)}`;
            if (key === turn.lastClickKey) turn.repeatClickCount++;
            else {
              turn.lastClickKey = key;
              turn.repeatClickCount = 1;
            }
            if (turn.repeatClickCount >= 5) {
              const pausedMsg =
                "已暂停：连续多次点击同一位置未产生变化，请检查页面后重试。";
              this.trace?.("⏸ " + pausedMsg);
              this.recordTurn(turn, pausedMsg, true);
              this.turn = null;
              turn.controller.abort();
              clearTimeout(this.timer);
              this.done(pausedMsg);
              this.renewIfIdle();
              return;
            }
            if (turn.repeatClickCount >= 3) {
              loopHint =
                " Warning: you have clicked the same area repeatedly. Inspect the new screen carefully and try a different control or shortcut.";
            }
          } else {
            turn.lastClickKey = "";
            turn.repeatClickCount = 0;
          }

          if (input.every((s) => s.action === "scroll")) {
            turn.scrollStreak++;
            if (turn.scrollStreak >= 4) {
              loopHint +=
                " Note: you have scrolled several times in a row. Check if you already have enough information on screen to answer the user, instead of scrolling back and forth.";
            }
          } else {
            turn.scrollStreak = 0;
          }

          executedSteps.push(...input);
        } else if (repeat) {
          this.trace?.("⚠️ 检测到重复操作，已跳过");
        }
        const output = skip
          ? "This action already ran. The duplicate was skipped. Stop and wait for a new request."
          : await this.act(input);
        if (this.turn !== turn) return;
        results.push({
          id: calls[i].id,
          name: "desktop",
          response: { output: (output || "Executed") + loopHint },
        });
      }
      if (executedSteps.length) {
        turn.lastActionSummary = summarizeSteps(executedSteps);
      }
      // The app already knows when an exact one-step request is complete.
      // Acknowledge it without asking the model to act or narrate again.
      if (single) {
        for (const message of this.wire.results(results, null, true))
          this.send(message);
        const finalReply = turn.target ? "Marked · " + turn.target : "Done";
        this.recordTurn(turn, finalReply, false);
        this.turn = null;
        turn.controller.abort();
        clearTimeout(this.timer);
        this.done(finalReply);
        this.renewIfIdle();
        return;
      }
      this.arm();
      const data = await this.screen.update(this.direct);
      if (this.turn !== turn) return;
      const geminiKey = this.getGeminiKey?.() || "";
      if (geminiKey && results.length) {
        this.deadline(turn);
        const assessment = await assessStepProgressWithDecision2({
          apiKey: geminiKey,
          goal: turn.userText || "spoken command",
          lastAction: turn.lastActionSummary || "",
          frameUrl: this.screen.previous || "",
          request: this.request,
          signal: turn.controller.signal,
        }).catch((e) => ({
          ok: false,
          error: e?.message || "Request failed",
        }));
        if (this.turn !== turn) return;
        if (assessment?.ok) {
          this.trace?.(
            `🧠 Decision 2：${assessment.goalStatus || "CONTINUE"} / ${assessment.nextAction || "UI_CLICK"}`,
          );
          if (assessment.goalStatus === "STUCK") turn.consecutiveStuck++;
          else turn.consecutiveStuck = 0;
          const notes = [
            `[Decision 2 评估：状态=${assessment.goalStatus || "CONTINUE"}，建议动作=${assessment.nextAction || "UI_CLICK"}]`,
          ];
          if (assessment.goalStatus === "DONE") {
            notes.push(
              "[系统提示：快速评估显示目标已完成，请直接总结结果回复用户，不要继续多余操作。]",
            );
          } else if (turn.consecutiveStuck >= 2) {
            notes.push(
              "[系统提示：快速评估显示连续两轮未推进，请更换操作方式（快捷键/内置动作/切换目标）或向用户说明卡点。]",
            );
          }
          results.at(-1).response.output += "\n" + notes.join("\n");
        } else if (assessment?.error) {
          this.trace?.(`⚠️ Decision 2 未生效：${assessment.error}`);
        }
      }
      turn.pending = null;
      this.deadline(turn);
      for (const message of this.wire.results(results, data))
        this.send(message);
    } catch (e) {
      if (this.turn === turn) throw e;
    }
  }
  barge() {
    this.stopPlay?.();
    if (!this.turn) return;
    this.turn.controller.abort();
    this.turn = null;
    clearTimeout(this.timer);
    this.cancel();
    this.done("Listening…");
  }
  interrupt() {
    this.turn?.controller.abort();
    this.cancel();
    if (this.turn || this.speaking) {
      this.turn = null;
      this.speaking = false;
      this.handle = null;
      this.disconnect();
      if (this.streaming) this.connect().catch((e) => this.fail(e.message));
    }
  }
  disconnect() {
    clearTimeout(this.timeout);
    clearTimeout(this.timer);
    this.screen?.close();
    this.screen = null;
    this.ready = false;
    this.connection = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    this.finishConnect?.();
    this.finishConnect = null;
  }
  close() {
    this.turn?.controller.abort();
    this.closed = true;
    this.turn = null;
    this.disconnect();
    this.handle = null;
  }
  fail(message) {
    if (this.closed) return;
    this.close();
    this.error(message);
  }
}
module.exports = { Gemini };
