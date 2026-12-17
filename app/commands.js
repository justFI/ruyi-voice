const { quickCommand } = require("./languages");
const { shortcut } = require("./shortcuts");
const folders = ["desktop", "downloads", "documents", "pictures", "videos"];
const programs = {
  calendar: ["Calendar", "outlookcal:"],
  mail: ["Mail", "mailto:"],
  calculator: ["Calculator", "calc.exe"],
  notes: ["Notes", "notepad.exe"],
  files: ["Finder", "explorer.exe"],
  browser: ["Safari", "https://www.google.com"],
  settings: ["System Settings", "ms-settings:"],
  music: ["Music", "spotify:"],
  camera: ["Photo Booth", "microsoft.windows.camera:"],
  spotify: ["Spotify", "spotify:"],
  chrome: ["Google Chrome", "chrome.exe"],
  slack: ["Slack", "slack:"],
  textedit: ["TextEdit", "notepad.exe"],
  notepad: ["TextEdit", "notepad.exe"],
  wechat: ["WeChat", "WeChat.exe"],
  lark: ["Lark", "Lark.exe"],
  telegram: ["Telegram", "Telegram.exe"],
  chatgpt: ["ChatGPT", "ChatGPT.exe"],
  cursor: ["Cursor", "Cursor.exe"],
  antigravity: ["Antigravity", "Antigravity.exe"],
  xcode: ["Xcode", "Xcode"],
  doubao: ["Doubao", "Doubao.exe"],
  doubaobrowser: ["豆包浏览器", "DoubaoBrowser.exe"],
  neteasemusic: ["NeteaseMusic", "cloudmusic.exe"],
  terminal: ["Terminal", "wt.exe"],
  steam: ["Steam", "steam.exe"],
  sourcetree: ["SourceTree", "SourceTree.exe"],
};
const zhApps = {
  微信: "wechat",
  飞书: "lark",
  电报: "telegram",
  telegram: "telegram",
  chatgpt: "chatgpt",
  cursor: "cursor",
  antigravity: "antigravity",
  xcode: "xcode",
  豆包: "doubao",
  豆包浏览器: "doubaobrowser",
  网易云: "neteasemusic",
  网易云音乐: "neteasemusic",
  音乐: "music",
  终端: "terminal",
  设置: "settings",
  系统设置: "settings",
  备忘录: "notes",
  访达: "files",
  文件: "files",
  日历: "calendar",
  邮件: "mail",
  谷歌浏览器: "chrome",
  chrome: "chrome",
  safari: "browser",
  steam: "steam",
  sourcetree: "sourcetree",
  下载: "downloads",
  桌面: "desktop",
  文稿: "documents",
  图片: "pictures",
  影片: "videos",
  视频: "videos",
};
const appNames = [...Object.keys(programs), ...folders];

function spoken(input) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:hey (?:ruyi|opensky),? |(?:ruyi|opensky),? )/, "")
    .replace(/^(?:can you |could you )/, "")
    .replace(/^please,? /, "")
    .replace(/,? please$/, "");
}
function resolveAppKey(raw, language) {
  if (typeof raw !== "string") return null;
  let candidate = raw
    .trim()
    .replace(/\s*[（(][^）)]*[）)]\s*$/g, "")
    .replace(/(?:客户端应用|客户端|应用程序|应用|程序)\s*$/g, "")
    .replace(/\s+(?:desktop\s+)?(?:app|application|client)\s*$/i, "")
    .trim();
  if (!candidate) return null;
  const lower = candidate.toLowerCase();
  if (Object.hasOwn(programs, lower)) return lower;
  if (
    (!language || language === "auto" || language.startsWith("zh")) &&
    Object.hasOwn(zhApps, lower) &&
    Object.hasOwn(programs, zhApps[lower])
  ) {
    return zhApps[lower];
  }
  const byDisplay = Object.keys(programs).find(
    (k) => programs[k][0].toLowerCase() === lower,
  );
  return byDisplay || null;
}
function local(input, language, platform = process.platform) {
  const literal = /^(type|label) ([\s\S]+)$/i.exec(input.trim());
  if (literal)
    return {
      action: literal[1].toLowerCase(),
      text: literal[2],
      ...(/^label$/i.test(literal[1]) ? { x: 500, y: 400 } : {}),
    };
  const text = spoken(input);
  const open = /^open (?:(?:my|the) )?([a-z]+)( folder)?$/.exec(text);
  if (
    open &&
    (folders.includes(open[1]) ||
      (!open[2] && Object.hasOwn(programs, open[1])))
  )
    return { action: "open", text: open[1] };
  const enQuit = /^(?:close|quit|exit)\s+(?:the\s+)?(.+?)$/.exec(text);
  if (enQuit) {
    const appKey = resolveAppKey(enQuit[1], language);
    if (appKey) return { action: "quit", text: appKey };
  }
  if (
    /^(?:please\s+)?(?:tidy|clean\s*up|organize|sort)\s+(?:my\s+)?desktop$/.test(
      text,
    )
  ) {
    return { action: "tidy_desktop" };
  }
  if (!language || language === "auto" || language.startsWith("zh")) {
    const zhOpen = /^打开\s*([^\s。.!！?？]+?)(?:文件夹)?[。.!！?？]*$/.exec(
      text,
    );
    if (zhOpen && Object.hasOwn(zhApps, zhOpen[1]))
      return { action: "open", text: zhApps[zhOpen[1]] };
    if (
      /^(?:请|帮我|麻烦)?(?:整理|收拾|清理)(?:一下|下)?(?:我的)?桌面[。.!！?？]*$/.test(
        input.trim(),
      )
    ) {
      return { action: "tidy_desktop" };
    }
    const zhQuit =
      /^(?:请|帮我|麻烦)?(?:关闭|关掉|退出)(?:一下)?\s*(.+?)[。.!！?？]*$/.exec(
        input.trim(),
      );
    if (zhQuit) {
      const appKey = resolveAppKey(zhQuit[1], language);
      if (appKey) return { action: "quit", text: appKey };
    }
  }
  const step = shortcut(text, platform);
  if (step) return step;
  // Keep punctuation keys (press primary+.) intact.
  const key =
    /^press ((?:(?:primary|ctrl|alt|shift|meta)\s*\+\s*){0,4}(?:f(?:1[0-2]|[1-9])|[a-z0-9,./=-]|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown))$/i;
  const chord = key.exec(input.trim()) || key.exec(text);
  if (chord) return { action: "press", text: chord[1] };
  if (text === "click") return { action: "click" };
  const record = /^record (\d+)(?: seconds?)?$/.exec(text);
  if (record) return { action: "record", seconds: +record[1] };
  return quickCommand(input, language);
}

// Resolve a short follow-up only after a successful local scroll. Never infer
// clicks, target coordinates, or a direction from a model's previous actions.
class LocalCommands {
  constructor(now = () => performance.now()) {
    this.now = now;
  }
  reset() {
    this.previous = null;
  }
  match(input, language) {
    const previous = this.previous;
    this.reset();
    if (
      previous &&
      this.now() - previous.at < 15000 &&
      /^(?:a little more|a bit more|scroll a little more)$/.test(spoken(input))
    )
      return { action: "scroll", dy: previous.direction * 200 };
    return local(input, language);
  }
  completed(step) {
    if (step.action === "scroll" && step.dy)
      this.previous = { at: this.now(), direction: Math.sign(step.dy) };
  }
}
const actions = [
  "open",
  "quit",
  "tidy_desktop",
  "move",
  "click",
  "double_click",
  "right_click",
  "scroll",
  "press",
  "type",
  "label",
  "box",
  "line",
  "copy_region",
  "record",
  "wait",
];
const number = { type: "number", minimum: 0, maximum: 1000 };
const maxSteps = 8;
const tool = {
  type: "function",
  name: "desktop",
  description: `Perform 1–${maxSteps} ordered actions per call, including waits. All positions and dimensions use 0 to 1000 on each axis. Inspect the new screen before the next batch. Note: copy_region only copies a region to the user's clipboard and NEVER sends an image back to you—never use copy_region to zoom in or read text. Use 'open' or 'quit' directly for known apps.`,
  parameters: {
    type: "object",
    required: ["steps"],
    properties: {
      doing: {
        type: "string",
        description:
          "Brief natural-language summary (1 short phrase in the user's language) of what you are doing in this step, e.g. '正在打开右键菜单整理桌面'. Never include coordinates or key codes.",
      },
      next: {
        type: "string",
        description:
          "Optional brief natural-language note of what needs to happen next, e.g. '接下来需要选择「使用叠放」'.",
      },
      steps: {
        type: "array",
        minItems: 1,
        maxItems: maxSteps,
        items: {
          type: "object",
          required: ["action"],
          properties: {
            action: { type: "string", enum: actions },
            x: number,
            y: number,
            w: number,
            h: number,
            text: {
              type: "string",
              description:
                "Literal typing, label, shortcut or app name: " +
                appNames.join(", "),
            },
            dy: {
              type: "integer",
              description: "Scroll amount. Positive down.",
            },
            seconds: {
              type: "number",
              description: "Recording length, 1–15 seconds",
            },
          },
        },
      },
    },
  },
};
function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps)
    throw Error(`Expected 1–${maxSteps} actions`);
  for (const s of steps) {
    if (!s || !actions.includes(s.action)) throw Error("Unsupported action");
    const { action: a, x, y, w, h } = s;
    if (
      ["open", "quit", "type", "press", "label"].includes(a) &&
      (typeof s.text !== "string" || !s.text || s.text.length > 5000)
    )
      throw Error("Invalid text");
    if (a === "open" && !appNames.includes(s.text))
      throw Error("Unsupported app");
    if (a === "quit" && !Object.hasOwn(programs, s.text))
      throw Error("Unsupported app");
    if (a === "scroll" && (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000))
      throw Error("Invalid scroll amount");
    if (
      a === "record" &&
      (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 15)
    )
      throw Error("Record 1–15 seconds");
    if (
      a === "wait" &&
      s.seconds != null &&
      (!Number.isFinite(s.seconds) || s.seconds <= 0 || s.seconds > 15)
    )
      throw Error("Wait 0.1–15 seconds");
    if (
      ["move", "label", "line", "box", "copy_region"].includes(a) ||
      x != null ||
      y != null
    ) {
      if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
        throw Error("Invalid position");
    }
    if (
      ["box", "line", "copy_region"].includes(a) &&
      (![w, h].every((n) => Number.isFinite(n) && n > 0) ||
        x + w > 1000 ||
        y + h > 1000)
    )
      throw Error("Invalid region");
  }
  return steps;
}
module.exports = {
  local,
  LocalCommands,
  programs,
  folders,
  validate,
  tool,
  maxSteps,
};
