const {
  app,
  BrowserWindow,
  globalShortcut,
  dialog,
  Notification,
  ipcMain,
  screen,
  desktopCapturer,
  session,
  systemPreferences,
  safeStorage,
  clipboard,
  ClipboardItem,
  nativeImage,
  shell,
  Menu,
  Tray,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { setTimeout: delay } = require("node:timers/promises");
const {
  languageCatalog,
  languageCode,
  languageInstructions,
  whisperLanguage,
} = require("./languages");
const { LocalCommands, folders, programs, validate } = require("./commands");
const Live = require("./realtime");
const { Gemini } = require("./gemini");
const LocalVision = require("./local-vision");
const MiniCPM = require("./minicpm");
const { Vercel, gatewayModels } = require("./vercel");
const { DeepSeek, deepseekModels } = require("./deepseek");
const {
  OpenCodeGo,
  OPENCODE_GO_PRESETS,
  OPENCODE_GO_CONSOLE_URL,
  DEFAULT_OPENCODE_PRESET,
  DEFAULT_OPENCODE_GO_MODELS,
  fetchOpenCodeGoModels,
} = require("./opencode");
const { TrialDeepSeek, trialStatus, ensureTrial } = require("./trial");
const { ready, discover } = require("./local-services");
const { Subscription, Server } = require("./codex");
const { OpenRouter, catalog } = require("./openrouter");
const {
  CustomOpenAI,
  DEFAULT_CUSTOM_URL,
  fetchCustomModels,
} = require("./custom");
const {
  Magpie,
  DEFAULT_MAGPIE_URL,
  fetchMagpieModels,
  resolveMagpieVoiceKey,
} = require("./magpie");
const {
  availableKey,
  modelSettings,
  resolveModelsForProvider,
  shouldStopOnSave,
  credentials,
  readKey,
  saveConfig,
  codexModels,
  liveModels,
  defaults,
  preferencesText,
} = require("./providers");
const { AgentRuntime } = require("./agent");
const { Updates } = require("./updates");
const { permissions, requestMicrophone } = require("./permissions");
const { Visibility } = require("./visibility");
const {
  pointerMode,
  movedDuringAction,
  watchMovement,
  alignWindowsPointer,
} = require("./input-guard");
const { mapNormalizedPoint, displayForCapture } = require("./coordinates");
const {
  DisplayTracker,
  matchCaptureSource,
  formatDisplaysSummary,
} = require("./displays");
const { SelfKeyGuard } = require("./key-guard");
const {
  createControlServer,
  defaultControlFilePath,
} = require("./control-server");
const {
  matchScrollCollectRequest,
  runScrollCollect,
} = require("./scroll-collect");
const {
  createLocalTTS,
  normalizeTtsVoice,
  normalizeTtsSpeed,
} = require("./tts");
let visibility;
let controlServer = null;
const taskWaiters = new Map();
const provider = () => config.provider || availableKey(config) || "trial";
let auth;
async function account(login) {
  auth?.close("Sign-in cancelled.");
  const client = (auth = new Server());
  try {
    const list = async () =>
      codexModels((await client.request("model/list")).data);
    if (await client.account()) return await list();
    if (!login) return [];
    const { authUrl, loginId } = await client.request("account/login/start", {
      type: "chatgpt",
    });
    const url = new URL(authUrl);
    if (url.origin !== "https://auth.openai.com")
      throw Error("Unexpected sign-in location.");
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Sign-in timed out. Try again.")),
        180000,
      );
      client.onError = (message) => {
        clearTimeout(timer);
        reject(Error(message));
      };
      client.onEvent = ({ method, params }) => {
        if (method !== "account/login/completed" || params.loginId !== loginId)
          return;
        clearTimeout(timer);
        if (params.success) resolve(true);
        else reject(Error("Sign-in was cancelled."));
      };
      shell.openExternal(authUrl).catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
    return await list();
  } finally {
    client.close();
    if (auth === client) auth = null;
  }
}
ipcMain.handle("account", (_, login) => account(login));
const shortcuts = new LocalCommands();
const keyGuard = new SelfKeyGuard();
const displayTracker = new DisplayTracker();
const linux = process.platform === "linux";
const driver = linux ? require("./linux").linux() : require("./native");
// Keep overlay bounds and input transparency under XWayland. Hyprland handles
// actual input and capture, including native Wayland clients.
if (driver.hypr) app.commandLine.appendSwitch("ozone-platform", "x11");
const mac = process.platform === "darwin";
let bar,
  overlay,
  tray,
  live,
  voice = false,
  busy = false,
  epoch = 0,
  previous,
  escapeTime = 0,
  idleTimer,
  clearMarks,
  cursorHideTimer,
  glowState = "idle",
  cursorActive = false,
  hasActiveMarks = false,
  pendingConfirm = null,
  capturedDisplayId = null,
  desiredDisplayId = null,
  lastFrameSize = null;
let config = {},
  configPath,
  historyPath,
  historyList = [],
  activeHistory = null,
  agent = null,
  shortcut;
const ui = (name, data) =>
  !bar.isDestroyed() && bar.webContents.send("ui", name, data);
const status = (text) => ui("status", text);
const activity = (text) => ui("activity", text);
const draft = (text) => ui("draft", text);
function saveHistory() {
  if (!historyPath) return;
  try {
    fs.writeFileSync(historyPath, JSON.stringify(historyList.slice(0, 50)), {
      mode: 0o600,
    });
  } catch {}
}
function startHistory(source, command) {
  if (!command?.trim()) return null;
  if (activeHistory) {
    finishHistory("stopped", "Interrupted");
  }
  const entry = {
    id: Date.now() + "-" + Math.random().toString(36).slice(2, 6),
    at: Date.now(),
    source,
    command: command.trim(),
    steps: [],
    outcome: "",
    status: "running",
  };
  historyList.unshift(entry);
  if (historyList.length > 50) historyList.length = 50;
  activeHistory = entry;
  saveHistory();
  ui("historyUpdated", historyList);
  return entry;
}
function finishHistory(finalStatus, outcome) {
  if (!activeHistory) return;
  activeHistory.status = finalStatus;
  if (outcome) activeHistory.outcome = outcome;
  const finished = activeHistory;
  activeHistory = null;
  saveHistory();
  ui("historyUpdated", historyList);
  const settle = taskWaiters.get(finished.id);
  if (settle) {
    taskWaiters.delete(finished.id);
    settle(finished);
  }
}
const trace = (text) => {
  if (activeHistory && text) {
    activeHistory.steps.push(text);
    saveHistory();
  }
  ui("trace", text);
};
const traceClear = () => ui("traceClear");
function formatStep(s) {
  switch (s.action) {
    case "open":
      return "正在打开 " + s.text;
    case "quit":
      return "正在退出 " + s.text;
    case "tidy_desktop":
      return "正在按类型整理桌面图标";
    case "close_chrome_tabs":
      return "正在清理 Chrome 不活跃标签页";
    case "switch_display":
      return "正在切换屏幕视角";
    case "click":
      return "正在点击目标位置";
    case "double_click":
      return "正在双击目标位置";
    case "right_click":
      return "正在打开右键菜单";
    case "move":
      return "正在移动光标";
    case "drag":
      return "正在滑动/拖拽";
    case "scroll":
      return s.dy >= 0 ? "正在向下滚动页面" : "正在向上滚动页面";
    case "type":
      return (
        "正在输入：「" +
        s.text.slice(0, 40) +
        (s.text.length > 40 ? "…" : "") +
        "」"
      );
    case "press":
      return "正在执行快捷键";
    case "label":
      return "正在标注：「" + s.text + "」";
    case "box":
    case "line":
      return "正在标注屏幕区域";
    case "copy_region":
      return "正在截图到剪贴板";
    case "record":
      return "正在录制屏幕";
    case "wait":
      return "正在等待界面响应…";
    default:
      return "正在执行操作";
  }
}
const primary = () => screen.getPrimaryDisplay();
const targetDisplay = () =>
  displayForCapture(
    screen.getAllDisplays(),
    capturedDisplayId || desiredDisplayId,
    primary(),
  );
const apiKey = () => readKey(provider(), config, safeStorage);
const permissionState = () =>
  permissions(process.platform, systemPreferences, driver.hypr);
const updates = new Updates({
  app,
  dialog,
  shell,
  Notification,
  busy: () => busy || voice,
  beforeRestart: () => stop(),
  progress: (text) => {
    tray?.setToolTip(text || (voice ? listeningTip() : "Ruyi"));
    ui("updateProgress", text);
  },
});
ipcMain.handle("checkUpdates", () => updates.check());
// Like update checks, pointer tolerance is available without a provider.
ipcMain.handle("pointerMode", (_, mode) => {
  if (mode !== pointerMode(mode)) throw Error("Unknown pointer tolerance.");
  const next = { ...config, pointerMode: mode };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
});
ipcMain.handle("automaticUpdates", (_, enabled) => {
  const next = { ...config, automaticUpdates: enabled === true };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  updates.schedule(next.automaticUpdates);
});
ipcMain.handle("guideOnly", (_, enabled) => {
  const next = { ...config, guideOnly: enabled === true };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  ui("guideOnly", next.guideOnly);
  return next.guideOnly;
});
ipcMain.handle("classicBar", (_, enabled) => {
  const next = { ...config, classicBar: enabled === true };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  ui("classicBar", next.classicBar);
  return next.classicBar;
});
ipcMain.handle("debugMode", (_, enabled) => {
  const next = { ...config, debugMode: enabled === true };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  ui("debugMode", next.debugMode);
  return next.debugMode;
});
ipcMain.handle("thinkingLevel", (_, level) => {
  const normalized = ["off", "medium", "high"].includes(level)
    ? level
    : "medium";
  const next = { ...config, thinkingLevel: normalized };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  if (live) live.thinkingLevel = normalized;
  ui("thinkingLevel", normalized);
  return normalized;
});
ipcMain.handle("quickProvider", (_, nextProvider) => {
  if (!nextProvider || typeof nextProvider !== "string") return provider();
  const next = { ...config, provider: nextProvider };
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  if (live) {
    live.close();
    live = null;
  }
  ui("provider", nextProvider);
  ui("model", modelSettings(next)[nextProvider] || "");
  return nextProvider;
});
const localTts = createLocalTTS({
  getOptions: () => ({
    voice: normalizeTtsVoice(config.ttsVoice),
    speed: normalizeTtsSpeed(config.ttsSpeed),
  }),
});
function stopSpeechOutput() {
  localTts.stop();
  live?.speech?.reset?.();
  ui("stopSpeak");
}
async function speakText(
  text,
  signal,
  { force = false, voice: voiceOpt, speed: speedOpt } = {},
) {
  if (!force && config.ttsEnabled === false) return;
  if (!text?.trim() || signal?.aborted) return;
  if (!localTts.isAvailable()) return;
  live?.speech?.reset?.();
  ui("speakStart");
  try {
    await localTts.synthesize(text, {
      signal,
      voice: voiceOpt ?? config.ttsVoice,
      speed: speedOpt ?? config.ttsSpeed,
      onChunk: (wav, meta) => {
        if (signal?.aborted) return;
        ui("speakChunk", { id: meta.id, audio: wav });
      },
    });
  } finally {
    live?.speech?.reset?.();
    ui("speakEnd");
  }
}
ipcMain.handle("ttsPref", (_, pref = {}) => {
  const next = { ...config };
  if (typeof pref.ttsEnabled === "boolean") next.ttsEnabled = pref.ttsEnabled;
  if (typeof pref.ttsVoice === "string")
    next.ttsVoice = normalizeTtsVoice(pref.ttsVoice);
  if (pref.ttsSpeed !== undefined && pref.ttsSpeed !== null)
    next.ttsSpeed = normalizeTtsSpeed(pref.ttsSpeed);
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  if (next.ttsEnabled === false) stopSpeechOutput();
  return {
    ttsEnabled: config.ttsEnabled !== false,
    ttsVoice: normalizeTtsVoice(config.ttsVoice),
    ttsSpeed: normalizeTtsSpeed(config.ttsSpeed),
  };
});
ipcMain.handle("ttsTest", async (_, opts = {}) => {
  if (!localTts.isAvailable()) {
    throw Error("本地语音模型文件未找到，请先运行离线资源同步脚本。");
  }
  await speakText("你好，我是如意，现在使用本地离线语音播报。", undefined, {
    force: true,
    voice: opts?.voice,
    speed: opts?.speed,
  });
  return true;
});
ipcMain.on("confirmDecision", (_, approved) => {
  const settle = pendingConfirm;
  pendingConfirm = null;
  ui("confirmClear");
  settle?.(approved === true);
});
function settings() {
  return {
    version: app.getVersion(),
    packaged: app.isPackaged,
    automaticUpdates: !!config.automaticUpdates,
    guideOnly: !!config.guideOnly,
    classicBar: !!config.classicBar,
    debugMode: config.debugMode !== false,
    thinkingLevel: config.thinkingLevel || "medium",
    ttsEnabled: config.ttsEnabled !== false,
    ttsVoice: normalizeTtsVoice(config.ttsVoice),
    ttsSpeed: normalizeTtsSpeed(config.ttsSpeed),
    provider: provider(),
    fallbackProvider: availableKey(config) || "trial",
    trial: trialStatus(config),
    opencodePreset: config.opencodePreset || DEFAULT_OPENCODE_PRESET,
    customUrl: config.customUrl || DEFAULT_CUSTOM_URL,
    magpieUrl: config.magpieUrl || DEFAULT_MAGPIE_URL,
    defaults,
    models: modelSettings(config),
    chatModels: config.chatModels || {},
    taskModels: config.taskModels || {},
    personality: config.personality || "",
    liveModels,
    credentials: credentials(config),
    language: languageCode(config.language),
    languages: languageCatalog(),
    preferences: preferencesText(config),
    slow: !!config.slow,
    pointerMode: pointerMode(config.pointerMode),
    speed: config.speed || "",
    shortcut,
    autoListen: !!config.autoListen,
    onboarded: !!config.onboarded,
    platform: process.platform,
    hypr: !!driver.hypr,
    permissions: permissionState(),
  };
}
ipcMain.handle("gatewayModels", async () => {
  const [models, speech] = await Promise.all([
    gatewayModels().catch(() => []),
    ready("whisper").then(
      () => true,
      () => false,
    ),
  ]);
  return { models, speech };
});
ipcMain.handle("deepseekModels", () => ({
  models: deepseekModels,
}));
ipcMain.handle("opencodeModels", async () => {
  try {
    const models = await fetchOpenCodeGoModels();
    return {
      models,
      presets: OPENCODE_GO_PRESETS,
      defaultPreset: DEFAULT_OPENCODE_PRESET,
      voiceReady: true,
      error: "",
    };
  } catch (e) {
    return {
      models: DEFAULT_OPENCODE_GO_MODELS,
      presets: OPENCODE_GO_PRESETS,
      defaultPreset: DEFAULT_OPENCODE_PRESET,
      voiceReady: true,
      error: e.message,
    };
  }
});
let routerList;
ipcMain.handle("routerModels", async () => {
  routerList = await catalog();
  return routerList;
});
ipcMain.handle("customModels", async (_, { baseUrl, key } = {}) => {
  const effectiveKey =
    (typeof key === "string" && key.trim()) ||
    readKey("custom", config, safeStorage) ||
    "";
  const [modelsResult, speech] = await Promise.all([
    fetchCustomModels(
      baseUrl || config.customUrl || DEFAULT_CUSTOM_URL,
      effectiveKey,
    )
      .then((models) => ({ models, error: "" }))
      .catch((e) => ({ models: [], error: e.message })),
    ready("whisper").then(
      () => true,
      () => false,
    ),
  ]);
  return { ...modelsResult, speech };
});
ipcMain.handle("magpieModels", async (_, baseUrl) => {
  const voiceReady = Boolean(
    resolveMagpieVoiceKey({
      ruyiDeepSeekKey: readKey("deepseek", config, safeStorage) || "",
    }),
  );
  try {
    const models = await fetchMagpieModels(
      baseUrl || config.magpieUrl || DEFAULT_MAGPIE_URL,
    );
    return { models, voiceReady, error: "" };
  } catch (e) {
    return { models: [], voiceReady, error: e.message };
  }
});
const openMicrophone = () =>
  shell.openExternal(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
  );
ipcMain.handle("permissions", async (_, action) => {
  if (action === "input" && mac) {
    systemPreferences.isTrustedAccessibilityClient(true);
    if (!systemPreferences.isTrustedAccessibilityClient(false))
      shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      );
  }
  if (action === "screen" && mac)
    shell.openExternal(
      "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    );
  if (action === "mic" && mac)
    await requestMicrophone(systemPreferences, openMicrophone);
  if (action === "mic" && process.platform === "win32")
    shell.openExternal("ms-settings:privacy-microphone");
  if (action === "help" && linux)
    shell.openExternal(
      "https://github.com/saadkamal/opensky/blob/main/docs/linux.md",
    );
  return permissionState();
});
ipcMain.handle("testScreen", async () => {
  if (driver.hypr) {
    const output = await driver.monitor();
    if (!(await driver.screenshot(output.name)).length)
      throw Error("No screen image from grim.");
    return true;
  }
  return false;
});
function position(height, width = config.classicBar ? 480 : 340) {
  const a = primary().workArea;
  bar.setBounds({
    x: Math.round(a.x + (a.width - width) / 2),
    y: a.y + 12,
    width,
    height,
  });
}
function show() {
  if (visibility) visibility.parked = false;
  if (!bar.isFocused()) previous = driver.active?.();
  bar.show();
  bar.focus();
  ui("focus");
}
async function release() {
  if (!bar.isFocused()) return;
  if (driver.hypr) {
    await driver.release();
    return;
  }
  if (linux) {
    bar.hide();
    bar.showInactive();
    return;
  }
  bar.blur();
  if (previous) driver.focus?.(previous);
}
function watchCtrlC() {
  if (keyGuard.hasPendingRewatch("Control+C")) return;
  if (!globalShortcut.isRegistered("Control+C"))
    globalShortcut.register("Control+C", () => {
      if (keyGuard.shouldIgnore("Control+C")) return;
      stop("已停止（Ctrl + C）");
    });
}
function unwatchCtrlC() {
  keyGuard.cancelRewatch("Control+C");
  if (globalShortcut.isRegistered("Control+C"))
    globalShortcut.unregister("Control+C");
}
function unwatchEscape() {
  keyGuard.cancelRewatch("Escape");
  if (globalShortcut.isRegistered("Escape"))
    globalShortcut.unregister("Escape");
}
function watchEscape() {
  if (keyGuard.hasPendingRewatch("Escape")) return;
  if (!globalShortcut.isRegistered("Escape"))
    globalShortcut.register("Escape", () => {
      if (keyGuard.shouldIgnore("Escape")) return;
      const now = Date.now();
      if (now - escapeTime < 1000) {
        stop();
        bar.hide();
      } else {
        stop();
        watchEscape();
        setTimeout(() => {
          if (!busy && !voice) unwatchEscape();
        }, 1050);
        status("Paused · Esc again to close");
      }
      escapeTime = now;
    });
}
function cancel() {
  keyGuard.cancelRewatch();
  disarm();
  epoch++;
  if (pendingConfirm) {
    const settle = pendingConfirm;
    pendingConfirm = null;
    ui("confirmClear");
    settle(false);
  }
  clearTimeout(clearMarks);
  clearTimeout(cursorHideTimer);
  glowState = "idle";
  cursorActive = false;
  hasActiveMarks = false;
  localTts.stop();
  ui("cancel");
  if (overlay && !overlay.isDestroyed()) {
    overlay.webContents.send("glow", "idle");
    overlay.webContents.send("cursor", { hidden: true });
    overlay.webContents.send("clear");
    overlay.hide();
  }
}
function stop(message = "") {
  shortcuts.reset();
  displayTracker.reset();
  clearTimeout(idleTimer);
  finishHistory(
    !message || /停止|Paused|Cancelled/i.test(message) ? "stopped" : "error",
    message || "已停止",
  );
  cancel();
  live?.close();
  live = null;
  voice = busy = false;
  visibility?.restore();
  tray?.setToolTip("Ruyi");
  unwatchEscape();
  unwatchCtrlC();
  ui("reset");
  activity("");
  draft("");
  if (message) ui("reply", message);
  else status("");
}
function listeningTip() {
  return liveModels[provider()] || provider() === "minicpm"
    ? "Ruyi · Sharing screen and microphone"
    : "Ruyi · Listening";
}
function finish(message) {
  displayTracker.reset();
  visibility?.restore();
  tray?.setToolTip(voice ? listeningTip() : "Ruyi");
  disarm();
  busy = false;
  unwatchCtrlC();
  activity("");
  finishHistory(
    /停止/.test(message || "") ? "stopped" : "done",
    message || "Done",
  );
  if (message && message !== "Listening…") {
    ui("reply", message);
    if (!config.classicBar) {
      showBubble({ text: message, tone: "info" });
    }
    if (
      voice &&
      live &&
      typeof live.synthesize !== "function" &&
      !/停止|Paused|Cancelled/i.test(message)
    ) {
      speakText(message).catch(() => {});
    }
  } else status(message);
  setGlow(voice ? "listening" : "idle");
  ui("busy", false);
  if (!voice) {
    unwatchEscape();
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      ui("release");
      live?.close();
      live = null;
    }, 90000);
  }
}
// Keep pointer/typing takeover disabled; stop only via explicit command, Stop button, Esc or Ctrl+C.
const cursor = () =>
  driver.hypr ? driver.cursor() : screen.getCursorScreenPoint();
function disarm() {}
function arm() {}
let requestId = 0;
const requests = new Map();
ipcMain.on("result", (_, id, value, error) => requests.get(id)?.(value, error));
async function media(kind, arg) {
  if (driver.hypr && kind !== "record") {
    const output = await driver.monitor();
    let img = nativeImage.createFromBuffer(
      await driver.screenshot(output.name),
    );
    if (img.isEmpty()) throw Error("No screen image from grim.");
    const { width, height } = img.getSize();
    if (kind === "crop") {
      const x = Math.floor((width * arg.x) / 1000),
        y = Math.floor((height * arg.y) / 1000);
      return img
        .crop({
          x,
          y,
          width: Math.max(1, Math.floor((width * arg.w) / 1000)),
          height: Math.max(1, Math.floor((height * arg.h) / 1000)),
        })
        .toDataURL();
    }
    if (Math.max(width, height) > 1440)
      img = img.resize(width >= height ? { width: 1440 } : { height: 1440 });
    return "data:image/jpeg;base64," + img.toJPEG(78).toString("base64");
  }
  const res = await new Promise((resolve, reject) => {
    const id = ++requestId;
    const timer = setTimeout(
      () => requests.get(id)?.(null, "Screen capture timed out."),
      25000,
    );
    requests.set(id, (value, error) => {
      clearTimeout(timer);
      requests.delete(id);
      if (error) reject(Error(error));
      else resolve(value);
    });
    ui("media", { id, kind, arg });
  });
  if (kind === "frame" && res && typeof res === "object" && res.url) {
    if (res.videoWidth > 0 && res.videoHeight > 0)
      lastFrameSize = { width: res.videoWidth, height: res.videoHeight };
    return res.url;
  }
  return res;
}
function syncOverlayBounds(bounds) {
  if (!overlay || overlay.isDestroyed() || !bounds?.width || !bounds?.height)
    return;
  const cur = overlay.getBounds();
  if (
    cur.x !== bounds.x ||
    cur.y !== bounds.y ||
    cur.width !== bounds.width ||
    cur.height !== bounds.height
  ) {
    overlay.setBounds(bounds);
  }
}
function ensureOverlay(bounds) {
  if (!overlay || overlay.isDestroyed()) return false;
  syncOverlayBounds(bounds || targetDisplay().bounds);
  overlay.showInactive();
  return true;
}
function maybeHideOverlay() {
  if (!overlay || overlay.isDestroyed()) return;
  if (glowState === "idle" && !cursorActive && !hasActiveMarks) {
    overlay.hide();
  }
}
function setGlow(state, bounds) {
  glowState = state || "idle";
  if (!overlay || overlay.isDestroyed()) return;
  if (glowState !== "idle") ensureOverlay(bounds);
  overlay.webContents.send("glow", glowState);
  if (glowState === "idle") maybeHideOverlay();
}
function showCursor(payload, bounds) {
  if (!overlay || overlay.isDestroyed()) return;
  clearTimeout(cursorHideTimer);
  if (!payload || payload.hidden) {
    cursorActive = false;
    overlay.webContents.send("cursor", { hidden: true });
    maybeHideOverlay();
    return;
  }
  cursorActive = true;
  ensureOverlay(bounds);
  overlay.webContents.send("cursor", payload);
  if (payload.state !== "confirming") {
    cursorHideTimer = setTimeout(() => {
      cursorActive = false;
      if (overlay && !overlay.isDestroyed()) {
        overlay.webContents.send("cursor", { hidden: true });
        maybeHideOverlay();
      }
    }, 3200);
  }
}
function showBubble(payload, bounds) {
  if (!overlay || overlay.isDestroyed() || !payload?.text) return;
  ensureOverlay(bounds);
  overlay.webContents.send("bubble", payload);
}
function toNormalized(point, bounds) {
  return {
    x: Math.max(
      0,
      Math.min(1000, ((point.x - bounds.x) / bounds.width) * 1000),
    ),
    y: Math.max(
      0,
      Math.min(1000, ((point.y - bounds.y) / bounds.height) * 1000),
    ),
  };
}
function ripple(point, bounds) {
  if (!overlay || overlay.isDestroyed() || !bounds?.width || !bounds?.height)
    return;
  const { x, y } = toNormalized(point, bounds);
  hasActiveMarks = true;
  ensureOverlay(bounds);
  overlay.webContents.send("mark", { action: "ripple", x, y });
  clearTimeout(clearMarks);
  clearMarks = setTimeout(() => {
    hasActiveMarks = false;
    if (overlay && !overlay.isDestroyed()) {
      overlay.webContents.send("clear");
      maybeHideOverlay();
    }
  }, 520);
}
function mark(s, bounds) {
  hasActiveMarks = true;
  ensureOverlay(bounds);
  overlay.webContents.send("mark", s);
  clearTimeout(clearMarks);
  clearMarks = setTimeout(() => {
    hasActiveMarks = false;
    if (overlay && !overlay.isDestroyed()) {
      overlay.webContents.send("clear");
      maybeHideOverlay();
    }
  }, 7000);
}
function highRiskReason(step) {
  if (step.action === "quit") return `即将退出「${step.text}」，是否继续？`;
  if (step.action === "close_chrome_tabs")
    return "即将关闭 Chrome 不活跃标签页，是否继续？";
  if (
    step.action === "press" &&
    /^(primary|meta|ctrl)\+(q|w|delete|backspace)$/i.test(step.text || "")
  ) {
    return `即将执行敏感快捷键「${step.text}」，是否继续？`;
  }
  return "";
}
async function requestConfirm(reason, token, cursorPos, bounds) {
  if (!bar || bar.isDestroyed() || !bar.isVisible()) return true;
  setGlow("confirming", bounds);
  if (cursorPos && bounds) {
    const norm = toNormalized(cursorPos, bounds);
    showCursor(
      { x: norm.x, y: norm.y, label: reason, state: "confirming" },
      bounds,
    );
  }
  ui("confirm", { text: reason });
  const approved = await new Promise((resolve) => {
    pendingConfirm = resolve;
  });
  if (token !== epoch) throw Error("Cancelled");
  if (!approved) {
    setGlow(voice ? "listening" : "idle");
    showCursor({ hidden: true });
    throw Error("已取消该操作");
  }
  setGlow("acting", bounds);
  return true;
}
async function frontmostAppInfo() {
  if (!mac) return { name: "", pid: 0 };
  try {
    const exec = promisify(execFile);
    const { stdout: front } = await exec("/usr/bin/lsappinfo", ["front"], {
      timeout: 400,
    });
    const asn = front.trim();
    if (!asn) return { name: "", pid: 0 };
    const { stdout: info } = await exec(
      "/usr/bin/lsappinfo",
      ["info", "-only", "name,pid", asn],
      { timeout: 400 },
    );
    const nameMatch = /^"([^"]+)"/.exec(info.trim());
    const name = nameMatch ? nameMatch[1] : "";
    const pidMatch = /\bpid\s*=\s*(\d+)/.exec(info);
    const pid = pidMatch ? Number(pidMatch[1]) : 0;
    return { name, pid };
  } catch {
    return { name: "", pid: 0 };
  }
}
async function frontmostApp() {
  return (await frontmostAppInfo()).name;
}
function safeWindows() {
  try {
    return typeof driver.windows === "function" ? driver.windows() : [];
  } catch {
    return [];
  }
}
async function resolveCaptureDisplay() {
  const prim = primary();
  if (driver.hypr) return { display: prim, needsSwitch: false };
  const displays = screen.getAllDisplays();
  if (displays.length <= 1) {
    desiredDisplayId = String(prim.id);
    return { display: prim, needsSwitch: false };
  }
  const { name: frontAppName, pid: frontAppPid } = await frontmostAppInfo();
  const windows = safeWindows();
  const cursorPoint = cursor();
  const { display } = displayTracker.resolveTargetDisplay({
    displays,
    primaryDisplay: prim,
    windows,
    frontAppName,
    frontAppPid,
    cursorPoint,
  });
  const target = display || prim;
  const nextId = String(target.id);
  const needsSwitch =
    capturedDisplayId != null && String(capturedDisplayId) !== nextId;
  desiredDisplayId = nextId;
  syncOverlayBounds(target.bounds);
  return { display: target, needsSwitch };
}
async function getDisplayContextSummary() {
  const parts = [];
  if (!driver.hypr) {
    const displays = screen.getAllDisplays();
    if (displays.length > 1) {
      const prim = primary();
      const summary = formatDisplaysSummary({
        displays,
        primaryDisplay: prim,
        activeDisplayId: capturedDisplayId || desiredDisplayId || prim.id,
        windows: safeWindows(),
      });
      if (summary) parts.push(summary);
    }
  }
  if (
    mac &&
    typeof driver.listElements === "function" &&
    typeof driver.formatElementsSummary === "function"
  ) {
    try {
      const { pid } = await frontmostAppInfo();
      if (pid > 0) {
        const elements = driver.listElements(pid, {
          maxElements: 45,
          timeoutMs: 110,
        });
        const bounds = targetDisplay().bounds;
        const elSummary = driver.formatElementsSummary(elements, bounds, 35);
        if (elSummary) parts.push(elSummary);
      }
    } catch {}
  }
  return parts.join("\n\n");
}
async function maybeRunScrollCollect(input, signal) {
  const match = matchScrollCollectRequest(input);
  if (!match) return null;
  const token = epoch;
  busy = true;
  ui("busy", true);
  setGlow("acting");
  watchEscape();
  watchCtrlC();
  const deepSeekKey = readKey("deepseek", config, safeStorage) || "";
  const geminiKey = readKey("gemini", config, safeStorage) || "";
  const thinkingLevel = config.thinkingLevel || "medium";
  trace(
    `🔄 启动滚动收集模式：目标 ${match.targetCount} 条（思考程度：${thinkingLevel}）`,
  );
  const res = await runScrollCollect({
    targetCount: match.targetCount,
    topic: match.topic,
    dy: match.dy,
    deepSeekKey,
    geminiKey,
    thinkingLevel,
    isCancelled: () => token !== epoch || Boolean(signal?.aborted),
    frame: async () => {
      if (visibility.park()) await delay(65);
      if (!driver.hypr) await resolveCaptureDisplay();
      const img = await media("frame");
      visibility?.restore();
      return img;
    },
    scroll: async (dy) => {
      const bounds = driver.hypr
        ? await driver.monitor()
        : targetDisplay().bounds;
      showCursor(
        {
          x: 500,
          y: 520,
          label: "正在向下滚动收集…",
          state: "acting",
        },
        bounds,
      );
      await driver.scroll(dy);
    },
    status: (text) => status(text),
    trace: (text) => trace(text),
    bubble: (text) => showBubble({ text, tone: "info", duration: 2400 }),
  });
  return res.summary;
}
async function closeChromeTabs() {
  if (!mac) {
    return "当前仅在 macOS 上支持自动清理 Chrome 标签页。";
  }
  const script = `
    const chrome = Application("Google Chrome");
    if (!chrome.running()) {
      JSON.stringify({ running: false, closed: 0, kept: 0 });
    } else {
      let closed = 0;
      let kept = 0;
      for (const win of chrome.windows()) {
        const activeIdx = win.activeTabIndex();
        const tabs = win.tabs();
        for (let i = tabs.length - 1; i >= 0; i--) {
          if (i + 1 === activeIdx) {
            kept++;
          } else {
            tabs[i].close();
            closed++;
          }
        }
      }
      JSON.stringify({ running: true, closed, kept });
    }
  `;
  const { stdout } = await promisify(execFile)(
    "/usr/bin/osascript",
    ["-l", "JavaScript", "-e", script],
    { timeout: 6000 },
  );
  const info = JSON.parse(stdout.trim());
  if (!info.running) return "Chrome 当前未运行。";
  if (!info.closed) return "Chrome 当前没有多余的不活跃标签页。";
  return `已关闭 Chrome 中 ${info.closed} 个不活跃标签页，保留了 ${info.kept} 个当前活跃标签页。`;
}
async function tidyDesktop() {
  if (mac) {
    await promisify(execFile)(
      "/usr/bin/osascript",
      [
        "-e",
        'tell application "Finder" to set arrangement of icon view options of window of desktop to arranged by kind',
      ],
      { timeout: 5000 },
    );
    return "已将桌面图标按类型整理对齐。如需将桌面文件按文件夹分类归档，请直接告诉我归类规则。";
  }
  return "请告诉我希望按什么规则整理桌面文件。";
}
async function quitProgram(name) {
  const entry = programs[name];
  if (!entry) throw Error("Unsupported app: " + name);
  const target = entry[mac ? 0 : 1];
  if (mac) {
    await promisify(execFile)(
      "/usr/bin/osascript",
      ["-e", `tell application "${target}" to quit`],
      { timeout: 5000 },
    );
    return "已退出 " + target;
  }
  if (process.platform === "win32") {
    if (!target.endsWith(".exe"))
      throw Error("Cannot quit " + name + " automatically on Windows.");
    await promisify(execFile)("taskkill", ["/IM", target], {
      timeout: 5000,
    }).catch(() => {});
    return "已退出 " + target;
  }
  await promisify(execFile)("pkill", ["-TERM", "-f", name], {
    timeout: 5000,
  }).catch(() => {});
  return "已退出 " + name;
}
async function openProgram(name) {
  if (folders.includes(name)) {
    const error = await shell.openPath(app.getPath(name));
    if (error) throw Error("Could not open the " + name + " folder.");
    return;
  }
  if (linux) return driver.launch(name);
  const target = programs[name][mac ? 0 : 1];
  if (mac) await promisify(execFile)("/usr/bin/open", ["-a", target]);
  else if (target.endsWith(".exe"))
    await new Promise((resolve, reject) => {
      const child = require("node:child_process").spawn(target, [], {
        detached: true,
        stdio: "ignore",
      });
      child.once("error", reject);
      child.once("spawn", () => {
        child.unref();
        resolve();
      });
    });
  else await shell.openExternal(target);
}
async function act(steps, localOnly = false, quiet = false) {
  disarm();
  if (!localOnly) shortcuts.reset();
  const token = epoch;
  const bounds = driver.hypr ? await driver.monitor() : targetDisplay().bounds;
  const mode = pointerMode(config.pointerMode);
  let last = await cursor(),
    result = "";
  const check = async (expected) => {
    const current = await cursor();
    if (token !== epoch) throw Error("Cancelled");
    if (expected && movedDuringAction(mode, expected, current)) {
      setGlow("paused", bounds);
      showBubble(
        {
          text: "检测到你在移动鼠标，已暂停礼让",
          tone: "warn",
          duration: 1800,
        },
        bounds,
      );
      let prev = current;
      const deadline = Date.now() + 900;
      while (Date.now() < deadline) {
        await delay(140);
        if (token !== epoch) throw Error("Cancelled");
        const next = await cursor();
        if (!movedDuringAction(mode, prev, next)) break;
        prev = next;
      }
      setGlow("acting", bounds);
      return await cursor();
    }
    return current;
  };
  setGlow("acting", bounds);
  for (const s of validate(steps)) {
    const a = s.action;
    if (token !== epoch) throw Error("Cancelled");
    const pointerInput = a.includes("click") || a === "scroll" || a === "drag";
    let observed;
    if (
      ![
        "label",
        "line",
        "box",
        "open",
        "quit",
        "tidy_desktop",
        "close_chrome_tabs",
        "switch_display",
        "record",
      ].includes(a)
    )
      observed = await check();
    if (!quiet) {
      const label = formatStep(s);
      status(label);
      trace(label);
    }
    const risk = highRiskReason(s);
    if (risk && !localOnly) {
      await requestConfirm(risk, token, null, bounds);
    }
    if (config.guideOnly && (a.includes("click") || a === "drag")) {
      const targetPt =
        s.x != null
          ? mapNormalizedPoint(s, bounds, driver.hypr ? null : lastFrameSize)
          : last;
      const norm = toNormalized(targetPt, bounds);
      const guideText =
        a === "right_click"
          ? "请右键这里"
          : a === "double_click"
            ? "请双击这里"
            : a === "drag"
              ? "请从这里拖拽"
              : "请点击这里";
      showCursor(
        {
          x: norm.x,
          y: norm.y,
          pulse: true,
          label: guideText,
          state: "acting",
        },
        bounds,
      );
      mark(
        {
          action: "box",
          x: Math.max(0, norm.x - 24),
          y: Math.max(0, norm.y - 24),
          w: 48,
          h: 48,
        },
        bounds,
      );
      mark({ action: "label", x: norm.x, y: norm.y, text: guideText }, bounds);
      result = "已为你标出目标位置（只指路模式）";
      continue;
    }
    if (["label", "box", "line"].includes(a)) {
      mark(s, bounds);
      continue;
    }
    if (a === "copy_region") {
      const data = await media("crop", s);
      await check();
      const prefix = "data:image/png;base64,";
      if (!data.startsWith(prefix)) throw Error("Expected a PNG screenshot");
      const image = new Blob(
        [Buffer.from(data.slice(prefix.length), "base64")],
        {
          type: "image/png",
        },
      );
      await clipboard.write([new ClipboardItem({ "image/png": image })]);
      result = "Screenshot copied";
      continue;
    }
    if (a === "record") {
      const data = await media("record", s.seconds);
      if (token !== epoch) return;
      const file = path.join(
        app.getPath("videos"),
        "Opensky-" + Date.now() + ".webm",
      );
      await fs.promises.writeFile(file, Buffer.from(data));
      result = "Saved " + file;
      continue;
    }
    if (a === "open") {
      await openProgram(s.text);
      if (!localOnly) await delay(220);
      continue;
    }
    if (a === "quit") {
      result = await quitProgram(s.text);
      if (!localOnly) await delay(220);
      continue;
    }
    if (a === "tidy_desktop") {
      result = await tidyDesktop();
      continue;
    }
    if (a === "close_chrome_tabs") {
      result = await closeChromeTabs();
      continue;
    }
    if (a === "switch_display") {
      const displays = screen.getAllDisplays();
      const prim = primary();
      const { name: frontAppName } = await frontmostAppInfo();
      const {
        display: nextDisplay,
        index,
        total,
      } = displayTracker.switchTo(s.text, {
        displays,
        primaryDisplay: prim,
        currentDisplayId: capturedDisplayId || desiredDisplayId || prim.id,
        frontAppName,
      });
      desiredDisplayId = String(nextDisplay.id);
      if (String(capturedDisplayId) !== desiredDisplayId) {
        ui("release");
        capturedDisplayId = null;
        lastFrameSize = null;
      }
      syncOverlayBounds(nextDisplay.bounds);
      const b = nextDisplay.bounds;
      result = `Switched to Display ${index}/${total} (${b.width}x${b.height} at ${b.x},${b.y})`;
      continue;
    }
    if (a === "wait") {
      const totalMs = Math.round(
        Math.min(15, Math.max(0.1, Number(s.seconds) || 0.4)) * 1000,
      );
      const end = Date.now() + totalMs;
      while (Date.now() < end) {
        if (token !== epoch) throw Error("Cancelled");
        await delay(Math.min(100, end - Date.now()));
      }
      continue;
    }
    if (mac && !systemPreferences.isTrustedAccessibilityClient(false))
      throw Error("Allow Accessibility in Settings to control apps.");
    const canNonStealClick =
      a.includes("click") &&
      typeof driver.clickWithoutSteal === "function" &&
      !config.slow;
    let actionTarget = last;
    if (s.x != null && (a === "move" || pointerInput)) {
      const p = mapNormalizedPoint(
        s,
        bounds,
        driver.hypr ? null : lastFrameSize,
      );
      actionTarget = p;
      const norm = toNormalized(p, bounds);
      showCursor(
        {
          x: norm.x,
          y: norm.y,
          pulse: a.includes("click"),
          label: quiet ? "" : formatStep(s),
          state: "acting",
        },
        bounds,
      );
      if (!canNonStealClick) {
        const start = last;
        const frames = config.slow ? 16 : 1;
        for (let i = 1; i <= frames; i++) {
          await check(i > 1 ? last : null);
          last = {
            x: Math.round(start.x + ((p.x - start.x) * i) / frames),
            y: Math.round(start.y + ((p.y - start.y) * i) / frames),
          };
          await driver.move(
            mac || driver.hypr ? last : screen.dipToScreenPoint(last),
          );
          if (frames > 1) await delay(12);
        }
        if (a.includes("click")) await delay(20);
        if (
          a.includes("click") ||
          (a === "scroll" && process.platform === "win32")
        )
          observed = await check(last);
      }
    }
    if (pointerInput) {
      if (visibility.park(actionTarget)) {
        await delay(45);
        observed = await check();
      }
      if (process.platform === "win32" && !canNonStealClick)
        alignWindowsPointer(actionTarget, observed, screen, driver.move);
    }
    if (a.includes("click")) {
      const button = a === "right_click" ? "right" : "left";
      const count = a === "double_click" ? 2 : 1;
      if (canNonStealClick) {
        const clickRes = await driver.clickWithoutSteal(
          actionTarget.x,
          actionTarget.y,
          {
            button,
            count,
            allowAX: true,
            deferRestore: true,
          },
        );
        if (clickRes?.method === "warp-restore") {
          await delay(55);
          clickRes.restore?.();
        }
        if (!quiet && config.debugMode !== false) {
          trace(
            clickRes?.method === "ax"
              ? "🖱 点击方式：控件直达（0 抢鼠标）"
              : "🖱 点击方式：瞬移点击 + 秒归位",
          );
        }
        last = await cursor();
      } else {
        await driver.click(actionTarget, button, count);
      }
      ripple(actionTarget, bounds);
    }
    if (a === "drag") {
      const target = mapNormalizedPoint(
        { x: s.toX, y: s.toY },
        bounds,
        driver.hypr ? null : lastFrameSize,
      );
      if (typeof driver.drag === "function") {
        await driver.drag(
          mac || driver.hypr ? last : screen.dipToScreenPoint(last),
          mac || driver.hypr ? target : screen.dipToScreenPoint(target),
        );
      } else {
        await driver.move(
          mac || driver.hypr ? target : screen.dipToScreenPoint(target),
        );
      }
      last = target;
      ripple(target, bounds);
    }
    if (a === "scroll") await driver.scroll(s.dy);
    if (a === "press") {
      // Otherwise our global stop shortcuts intercept Escape or Ctrl+C before
      // they reach the active app, or catch our own asynchronously-delivered
      // synthesized key press after re-registering.
      await keyGuard.runProtectedPress(s.text, () => driver.press(s.text), {
        isRegistered: (key) => globalShortcut.isRegistered(key),
        unregister: (key) =>
          key === "Control+C" ? unwatchCtrlC() : unwatchEscape(),
        rewatch: {
          Escape: watchEscape,
          "Control+C": watchCtrlC,
        },
        shouldRewatch: {
          Escape: () => token === epoch && (busy || voice),
          "Control+C": () => token === epoch && busy,
        },
      });
    }
    if (a === "type") {
      for (const chunk of linux ? [s.text] : s.text.match(/.{1,60}/gsu)) {
        await check();
        await driver.type(chunk);
        await delay(6);
      }
    }
    if (!localOnly) await delay(config.slow ? 250 : 40);
  }
  if (
    !localOnly &&
    steps.some(
      (s) =>
        s.action.includes("click") ||
        s.action === "open" ||
        s.action === "press",
    )
  )
    await delay(90);
  return result;
}
function configured() {
  return Boolean(config.provider || availableKey(config) || config.onboarded);
}
function connect() {
  if (!configured())
    throw Error(
      "Choose a connection in Settings and save before sharing your screen.",
    );
  clearTimeout(idleTimer);
  if (live) return live;
  const mode = provider();
  let trialInfo = trialStatus(config);
  if (mode === "trial") {
    const ensured = ensureTrial(config);
    trialInfo = ensured.status;
    if (ensured.changed && configPath) {
      config = ensured.config;
      try {
        fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
      } catch {}
    }
  }
  const key = apiKey();
  if (mode === "vercel" && !key)
    throw Error("Add your Vercel AI Gateway API key in Settings.");
  if (mode === "deepseek" && !key)
    throw Error("Add your DeepSeek API key in Settings.");
  if (mode === "opencode" && !key)
    throw Error("Add your OpenCode Go API key in Settings.");
  if (mode === "openrouter" && !key)
    throw Error("Add your OpenRouter API key in Settings.");
  if (mode === "api" && !key)
    throw Error(
      "Add an OpenAI API key in Settings for voice and screen requests.",
    );
  const Client = {
    trial: TrialDeepSeek,
    chatgpt: Subscription,
    api: Live,
    gemini: Gemini,
    routerlive: Gemini,
    ollama: LocalVision,
    studio: LocalVision,
    minicpm: MiniCPM,
    openrouter: OpenRouter,
    vercel: Vercel,
    deepseek: DeepSeek,
    opencode: OpenCodeGo,
    custom: CustomOpenAI,
    magpie: Magpie,
  }[mode];
  let settled;
  function prepare() {
    if (visibility.park()) {
      tray.setToolTip(voice ? listeningTip() : "Ruyi · Working");
      settled = delay(65);
    }
  }
  const resolvedModels = resolveModelsForProvider(mode, config);
  return (live = new Client(key, {
    prepare,
    provider: mode,
    model: resolvedModels.model,
    chatModel: resolvedModels.chatModel,
    taskModel: resolvedModels.taskModel,
    agent,
    customUrl: config.customUrl || DEFAULT_CUSTOM_URL,
    magpieUrl: config.magpieUrl || DEFAULT_MAGPIE_URL,
    getDeepSeekKey: () => readKey("deepseek", config, safeStorage) || "",
    getGeminiKey: () => readKey("gemini", config, safeStorage) || "",
    trialEndpoint: trialInfo.endpoint,
    trialDeviceId: trialInfo.deviceId,
    trialToken: config.trialToken || "",
    onTrialToken: (token) => {
      if (!token || config.trialToken === token) return;
      config = { ...config, trialToken: token };
      if (configPath) {
        try {
          fs.writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
        } catch {}
      }
    },
    getTrialRemaining: () => trialStatus(config).remainingMs,
    onTrialExpired: () => ui("trialExpired", trialStatus(config)),
    speed: config.speed,
    thinkingLevel: config.thinkingLevel || "medium",
    tryMatchScrollCollect: (text) => matchScrollCollectRequest(text),
    scrollCollect: (text, signal) => maybeRunScrollCollect(text, signal),
    selected: (model) => ui("model", model),
    audioEnabled: !!config.routerAudio,
    language: languageCode(config.language),
    preferences: [
      languageInstructions(config.language),
      preferencesText(config),
    ]
      .filter(Boolean)
      .join("\n"),
    cancel,
    shortcuts,
    act,
    activeApp: frontmostApp,
    screenContext: getDisplayContextSummary,
    trace,
    traceClear,
    activity,
    draft,
    recordCommand: (source, text) => startHistory(source, text),
    done: finish,
    speak: (text, signal) => speakText(text, signal),
    play: (audio) => ui("speak", audio),
    stopPlay: stopSpeechOutput,
    preview: () => visibility?.restore(),
    error: (message) => {
      stop(message);
      if (
        mode === "chatgpt" &&
        /Sign in with ChatGPT|available ChatGPT vision model|Codex CLI/.test(
          message,
        )
      )
        ui("reconnect");
    },
    status: (text) => {
      busy = true;
      ui("busy", true);
      setGlow("acting");
      watchEscape();
      watchCtrlC();
      status(text);
    },
    frame: async (background = false) => {
      const token = epoch;
      // Keep the sharing indicator and Stop button visible between commands.
      if (background !== true) prepare();
      await settled;
      if (token !== epoch) return "";
      let switchDisplay = false;
      if (background !== true && !driver.hypr) {
        const resolved = await resolveCaptureDisplay();
        if (token !== epoch) return "";
        switchDisplay = resolved.needsSwitch;
      }
      const img = await media(
        "frame",
        switchDisplay ? { switchDisplay: true } : undefined,
      );
      if (token === epoch && background !== true) visibility?.restore();
      return img;
    },
    arm,
  }));
}
ipcMain.handle("settings", settings);
ipcMain.handle("licenses", () => {
  const candidates = [
    path.join(__dirname, "../THIRD_PARTY_LICENSES.md"),
    path.join(process.resourcesPath || "", "THIRD_PARTY_LICENSES.md"),
    path.join(__dirname, "../LICENSE"),
  ];
  for (const file of candidates) {
    if (file && fs.existsSync(file)) return fs.readFileSync(file, "utf8");
  }
  return "MIT License — Copyright (c) 2026 Saad Kamal and Opensky contributors.";
});
ipcMain.handle("history", () => historyList);
ipcMain.handle("clearHistory", () => {
  historyList = [];
  activeHistory = null;
  saveHistory();
  return [];
});
ipcMain.handle("memories", () =>
  agent
    ? {
        memories: agent.getMemories(),
        profile: agent.getProfile(),
        followups: agent.getFollowups(),
      }
    : { memories: [], profile: null, followups: [] },
);
ipcMain.handle("deleteMemory", (_, id) =>
  agent ? agent.deleteMemory(id) : false,
);
ipcMain.handle("clearMemories", () => {
  agent?.clearMemories();
  return true;
});
ipcMain.handle("clearConversation", () => {
  agent?.clearConversation();
  return true;
});
ipcMain.handle("localModels", (_, id) => discover(id));
ipcMain.handle("localGuide", () =>
  shell.openExternal(
    "https://github.com/saadkamal/opensky/blob/main/docs/local.md",
  ),
);
ipcMain.handle("getKey", (_, id) => {
  if (id === "vercel")
    return shell.openExternal(
      "https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai-gateway%2Fapi-keys&title=AI+Gateway+API+Keys",
    );
  if (id === "gemini")
    return shell.openExternal("https://aistudio.google.com/apikey");
  if (id === "routerlive" || id === "openrouter")
    return shell.openExternal("https://openrouter.ai/settings/keys");
  if (id === "api")
    return shell.openExternal("https://platform.openai.com/api-keys");
  if (id === "deepseek")
    return shell.openExternal("https://platform.deepseek.com/api_keys");
  if (id === "opencode") return shell.openExternal(OPENCODE_GO_CONSOLE_URL);
});
ipcMain.handle("save", (_, prefs) => {
  const prev = config;
  const next = saveConfig(prev, prefs, safeStorage);
  if (prefs.provider === "openrouter") {
    const entry = routerList?.find((m) => m.id === prefs.model);
    next.routerAudio = entry?.audio ?? prefs.model === defaults.openrouter;
    if (!next.routerAudio) next.autoListen = false;
  }
  fs.writeFileSync(configPath, JSON.stringify(next), { mode: 0o600 });
  config = next;
  agent?.setPersonality(next.personality || "");
  if (shouldStopOnSave(prev, next, { busy })) {
    stop();
  } else if (live) {
    live.language = languageCode(next.language);
    live.preferences = [
      languageInstructions(next.language),
      preferencesText(next),
    ]
      .filter(Boolean)
      .join("\n");
  }
  return settings();
});
ipcMain.on("resize", (_, payload) => {
  if (bar.isDestroyed()) return;
  const rawHeight =
    payload && typeof payload === "object" ? payload.height : payload;
  const rawWidth =
    payload && typeof payload === "object" && payload.width
      ? payload.width
      : 480;
  const width = Math.max(260, Math.min(520, Math.ceil(rawWidth)));
  const height = Math.max(64, Math.min(670, Math.ceil(rawHeight)));
  const bounds = bar.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const centerX = bounds.x + bounds.width / 2;
  const x = Math.max(
    area.x,
    Math.min(Math.round(centerX - width / 2), area.x + area.width - width),
  );
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height));
  if (
    bounds.width !== width ||
    bounds.height !== height ||
    bounds.x !== x ||
    bounds.y !== y
  )
    bar.setBounds({ x, y, width, height });
});
ipcMain.on("stop", () => stop());
ipcMain.on("settingsOpen", () => {
  if (voice && !busy) stop();
});
ipcMain.on("hide", () => {
  stop();
  bar.hide();
});
let silentMicNotified = false;
ipcMain.on("audio", (_, bytes) => {
  if (!voice || !live) return;
  live.audio(bytes);
  const stats = live.speech?.stats;
  if (
    !silentMicNotified &&
    stats &&
    stats.packets >= 150 &&
    stats.maxRms === 0
  ) {
    silentMicNotified = true;
    const warn =
      "未检测到麦克风声音，请检查「系统设置 → 隐私与安全性 → 麦克风」中是否重新勾选 Ruyi，或检查当前输入设备。";
    trace("⚠️ " + warn);
    activity(warn);
  }
});
ipcMain.handle("voice", async (_, automatic = false) => {
  const requested = epoch;
  if (
    ["studio", "ollama", "vercel", "custom"].includes(provider()) &&
    !whisperLanguage(config.language)
  )
    throw Error(
      "Whisper cannot transcribe this language. Use text or change your connection or language.",
    );
  if (provider() === "api" && !apiKey())
    throw Error("Add an OpenAI API key in Settings first.");
  if (mac)
    await requestMicrophone(
      systemPreferences,
      automatic ? null : openMicrophone,
    );
  if (requested !== epoch) return;
  let client;
  try {
    client = connect();
  } catch (e) {
    if (provider() === "chatgpt") ui("reconnect");
    throw e;
  }
  if (requested !== epoch) return;
  if (client.voiceReady) {
    watchEscape();
    ui("busy", true);
    status(
      provider() === "chatgpt"
        ? "Connecting to ChatGPT…"
        : provider() === "trial"
          ? "Starting Ruyi 10-min Trial…"
          : provider() === "deepseek"
            ? "Connecting to DeepSeek…"
            : provider() === "opencode"
              ? "Connecting to OpenCode Go…"
              : liveModels[provider()]
                ? "Connecting to Gemini Live…"
                : provider() === "openrouter"
                  ? "Preparing OpenRouter…"
                  : provider() === "custom"
                    ? "Preparing Custom OpenAI…"
                    : provider() === "magpie"
                      ? "Preparing Magpie…"
                      : provider() === "minicpm"
                        ? "Loading MiniCPM Live…"
                        : "Checking local Whisper…",
    );
    await client.voiceReady();
  }
  if (requested !== epoch) return;
  await release();
  if (requested !== epoch) return;
  voice = true;
  silentMicNotified = false;
  if (config.ttsEnabled !== false && localTts.isAvailable()) {
    localTts.warmup(normalizeTtsVoice(config.ttsVoice)).catch(() => {});
  }
  ui("busy", false);
  tray.setToolTip(listeningTip());
  watchEscape();
  setGlow("listening");
  status("Listening…");
  return { capture: !driver.hypr, rate: client.rate || 24000 };
});
// Prepare the local CLI during typing. No microphone, frames or prompt are sent.
ipcMain.on("warm", () => {
  if (!configured() || provider() !== "chatgpt" || live || busy || voice)
    return;
  try {
    const candidate = connect();
    const report = candidate.error;
    candidate.error = (message) => {
      if (busy || voice) report(message);
      else if (live === candidate) {
        live = null;
        if (
          /Sign in with ChatGPT|available ChatGPT vision model|Codex CLI/.test(
            message,
          )
        )
          ui("reconnect");
      }
    };
    idleTimer = setTimeout(() => {
      if (live === candidate) {
        candidate.close();
        live = null;
      }
    }, 90000);
  } catch (e) {
    if (/Codex CLI/.test(e.message)) ui("reconnect");
  }
});
async function runCommand(input, { source = "text", onStart } = {}) {
  if (!input?.trim()) return null;
  const step = shortcuts.match(input, config.language);
  if (!step && !configured()) {
    if (source === "text") ui("setup", input);
    return null;
  }
  if (live) live.interrupt();
  else cancel();
  traceClear();
  const entry = startHistory(source, input);
  onStart?.(entry);
  trace("⌨ 指令：「" + input.trim() + "」");
  watchEscape();
  watchCtrlC();
  clearTimeout(idleTimer);
  const token = epoch;
  busy = true;
  ui("busy", true);
  setGlow("acting");
  try {
    await release();
    if (token !== epoch) return entry;

    if (step) {
      if (
        ![
          "label",
          "open",
          "quit",
          "tidy_desktop",
          "close_chrome_tabs",
          "record",
          "copy_region",
        ].includes(step.action)
      )
        await delay(35);
      if (token !== epoch) return entry;
      const result = await act([step], true);
      if (token === epoch) {
        shortcuts.completed(step);
        finish(result || "Done");
      }
    } else if (matchScrollCollectRequest(input)) {
      const summary = await maybeRunScrollCollect(input);
      if (token === epoch) finish(summary || "Done");
    } else {
      const client = connect();
      await client.ask(input).catch((e) => client.fail(e.message));
    }
  } catch (e) {
    if (token === epoch) stop(e.message);
  }
  return entry;
}
function executeExternalCommand(
  command,
  { timeoutMs = 120000, interrupt = false } = {},
) {
  if ((busy || voice) && !interrupt) {
    return Promise.resolve({
      ok: false,
      httpStatus: 409,
      status: "busy",
      error:
        "Ruyi is currently busy with another task. Try again or call ruyi_stop first.",
    });
  }
  const step = shortcuts.match(command, config.language);
  if (!step && !configured()) {
    return Promise.resolve({
      ok: false,
      httpStatus: 400,
      status: "error",
      error:
        "Ruyi is not configured. Open Ruyi Settings -> Connection and choose a provider (e.g. Ruyi Free Trial or DeepSeek) first.",
    });
  }
  const startedAt = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    let timer = null;
    let entryId = null;

    const done = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (entryId) taskWaiters.delete(entryId);
      resolve(payload);
    };

    runCommand(command, {
      source: "mcp",
      onStart: (entry) => {
        entryId = entry.id;
        taskWaiters.set(entry.id, (finished) => {
          done({
            ok: finished.status === "done",
            httpStatus:
              finished.status === "done"
                ? 200
                : finished.status === "stopped"
                  ? 200
                  : 500,
            id: finished.id,
            status: finished.status,
            command: finished.command,
            outcome: finished.outcome,
            steps: [...finished.steps],
            durationMs: Date.now() - startedAt,
          });
        });
        timer = setTimeout(() => {
          const steps = [...entry.steps];
          if (entryId) taskWaiters.delete(entryId);
          stop("任务超时");
          done({
            ok: false,
            httpStatus: 504,
            id: entry.id,
            status: "timeout",
            command: entry.command,
            error: `Task timed out after ${timeoutMs}ms`,
            steps,
            durationMs: Date.now() - startedAt,
          });
        }, timeoutMs);
        timer.unref?.();
      },
    }).catch((e) => {
      done({
        ok: false,
        httpStatus: 500,
        status: "error",
        command,
        error: e?.message || "Execution failed",
        steps: [],
        durationMs: Date.now() - startedAt,
      });
    });
  });
}
ipcMain.on("command", (_, input) => {
  void runCommand(input, { source: "text" });
});
function windowFor(file, options) {
  const win = new BrowserWindow({
    frame: false,
    transparent: true,
    resizable: false,
    hasShadow: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      sandbox: true,
      contextIsolation: true,
      backgroundThrottling: false,
    },
    ...options,
  });
  win.setAlwaysOnTop(true, "floating");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, file + ".html"));
  return win;
}
if (!app.requestSingleInstanceLock() || process.argv.includes("--stop"))
  app.quit();
else
  app.whenReady().then(() => {
    configPath = path.join(app.getPath("userData"), "preferences.json");
    historyPath = path.join(app.getPath("userData"), "history.json");
    if (fs.existsSync(configPath)) {
      try {
        const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
        if (saved && typeof saved === "object") config = saved;
      } catch {
        console.warn("Could not read preferences. Using defaults.");
      }
    }
    if (fs.existsSync(historyPath)) {
      try {
        const saved = JSON.parse(fs.readFileSync(historyPath, "utf8"));
        if (Array.isArray(saved)) historyList = saved.slice(0, 50);
      } catch {}
    }
    agent = new AgentRuntime({
      dataDir: app.getPath("userData"),
      personality: config.personality || "",
    });
    session.defaultSession.setDisplayMediaRequestHandler(
      async (req, callback) => {
        if (req.frame !== bar.webContents.mainFrame) return callback({});
        try {
          const sources = await desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: { width: 0, height: 0 },
          });
          const prim = primary();
          const targetId = desiredDisplayId || String(prim.id);
          const video = matchCaptureSource(sources, targetId, prim.id);
          capturedDisplayId = video?.display_id || targetId;
          lastFrameSize = null;
          const activeDisp = displayForCapture(
            screen.getAllDisplays(),
            capturedDisplayId,
            prim,
          );
          if (activeDisp) syncOverlayBounds(activeDisp.bounds);
          callback(video ? { video } : {});
        } catch {
          callback({});
        }
      },
    );
    overlay = windowFor("overlay", { focusable: false, ...primary().bounds });
    overlay.setIgnoreMouseEvents(true);
    const initialWidth = config.classicBar ? 480 : 340;
    bar = windowFor("bar", {
      width: initialWidth,
      height: 82,
      ...(mac ? { type: "panel" } : {}),
    });
    visibility = new Visibility(bar);
    position(82, initialWidth);
    if (process.platform === "win32")
      setInterval(() => {
        if (!bar.isFocused()) previous = driver.active();
      }, 200).unref();
    const toggle = () => {
      if (bar.isFocused()) {
        stop();
        bar.hide();
      } else show();
    };
    shortcut = mac
      ? globalShortcut.register("Alt+Space", toggle)
        ? "Option + Space"
        : globalShortcut.register("Control+Space", toggle)
          ? "Ctrl + Space"
          : "Tray only"
      : globalShortcut.register("Control+Space", toggle)
        ? "Ctrl + Space"
        : globalShortcut.register("Alt+Space", toggle)
          ? "Alt + Space"
          : "Tray only";
    tray = new Tray(
      nativeImage
        .createFromPath(path.join(__dirname, "../assets/tray.png"))
        .resize({ width: 18, height: 18 }),
    );
    tray.setToolTip("Ruyi");
    const loginItem =
      app.isPackaged && (mac || process.platform === "win32")
        ? [
            {
              label: "Launch at Login",
              type: "checkbox",
              checked: app.getLoginItemSettings().openAtLogin,
              click: (item) =>
                app.setLoginItemSettings({ openAtLogin: item.checked }),
            },
          ]
        : [];
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "Show Ruyi", click: show },
        { label: "Stop", click: () => stop() },
        ...loginItem,
        {
          label: "About Ruyi & Open Source Licenses…",
          click: () => {
            show();
            ui("openAbout");
          },
        },
        { label: "Check for Updates…", click: () => updates.check() },
        { type: "separator" },
        { label: "Quit Ruyi", click: () => app.quit() },
      ]),
    );
    tray.on("click", show);
    updates.schedule(config.automaticUpdates);
    controlServer = createControlServer({
      controlFile: defaultControlFilePath(app.getPath("userData")),
      getStatus: () => ({
        running: true,
        pid: process.pid,
        busy,
        voice,
        configured: configured(),
        provider: provider(),
        model: modelSettings(config)[provider()] || null,
        language: languageCode(config.language),
        voiceStats: {
          micPermission: mac
            ? systemPreferences.getMediaAccessStatus("microphone")
            : "unknown",
          speech: live?.speech?.stats || null,
          lastAsrText: live?.lastAsrText || "",
          lastAsrError: live?.lastAsrError || "",
          ttsAvailable: localTts.isAvailable(),
        },
        activeTask: activeHistory
          ? {
              id: activeHistory.id,
              source: activeHistory.source,
              command: activeHistory.command,
              status: activeHistory.status,
              steps: [...activeHistory.steps],
              startedAt: activeHistory.at,
            }
          : null,
        historyCount: historyList.length,
        recentHistory: historyList.slice(0, 5).map((h) => ({
          id: h.id,
          at: h.at,
          source: h.source,
          command: h.command,
          status: h.status,
          outcome: h.outcome,
          stepsCount: Array.isArray(h.steps) ? h.steps.length : 0,
        })),
      }),
      executeCommand: executeExternalCommand,
      stopCommand: () => {
        const wasActive = Boolean(busy || voice || activeHistory);
        stop("已停止（外部请求）");
        return { stopped: true, wasActive };
      },
    });
    controlServer.start().catch((e) => {
      console.warn("Could not start local control server:", e.message);
    });
    app.on("activate", show);
    app.on("second-instance", (_, argv) => {
      if (argv.includes("--stop")) {
        stop();
        bar.hide();
      } else show();
    });
    const onDisplayChange = () => {
      displayTracker.reset();
      capturedDisplayId = null;
      desiredDisplayId = null;
      lastFrameSize = null;
      ui("release");
      if (!overlay.isDestroyed()) overlay.setBounds(primary().bounds);
      const b = bar.getBounds();
      position(b.height, b.width);
    };
    screen.on("display-metrics-changed", onDisplayChange);
    screen.on("display-added", onDisplayChange);
    screen.on("display-removed", onDisplayChange);
    bar.once("ready-to-show", show);
    bar.on("closed", () => {
      disarm();
      clearTimeout(clearMarks);
      live?.close();
      auth?.close();
      localTts.close().catch(() => {});
      app.quit();
    });
  });
app.on("will-quit", () => {
  keyGuard.cancelRewatch();
  controlServer?.close();
  live?.close();
  auth?.close();
  localTts.close().catch(() => {});
  globalShortcut.unregisterAll();
});
