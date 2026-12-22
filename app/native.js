// Bind once. No shell or helper process on the input path.
const ffi = require("koffi");
const { windowsTyping } = require("./input-guard");
const { normalizeShortcut } = require("./commands");
const mac = process.platform === "darwin";
const keys = {
  enter: [36, 13],
  tab: [48, 9],
  space: [49, 32],
  escape: [53, 27],
  backspace: [51, 8],
  delete: [117, 46],
  left: [123, 37],
  right: [124, 39],
  down: [125, 40],
  up: [126, 38],
  home: [115, 36],
  end: [119, 35],
  pageup: [116, 33],
  pagedown: [121, 34],
  primary: [55, 17],
  ctrl: [59, 17],
  shift: [56, 16],
  alt: [58, 18],
  meta: [55, 91],
  "-": [27, 189],
  "=": [24, 187],
  ",": [43, 188],
  ".": [47, 190],
  "/": [44, 191],
  "[": [33, 219],
  "]": [30, 221],
  f1: [122, 112],
  f2: [120, 113],
  f3: [99, 114],
  f4: [118, 115],
  f5: [96, 116],
  f6: [97, 117],
  f7: [98, 118],
  f8: [100, 119],
  f9: [101, 120],
  f10: [109, 121],
  f11: [103, 122],
  f12: [111, 123],
};
[
  0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32,
  9, 13, 7, 16, 6,
].forEach((code, i) => (keys[String.fromCharCode(97 + i)] = [code, 65 + i]));
[29, 18, 19, 20, 21, 23, 22, 26, 28, 25].forEach(
  (code, i) => (keys[i] = [code, 48 + i]),
);

function quartz() {
  const lib = ffi.load(
    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",
  );
  const cf = ffi.load(
    "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
  );
  const point = ffi.struct("SkyPoint", { x: "double", y: "double" });
  const rectStruct = ffi.struct("SkyCGRect", {
    x: "double",
    y: "double",
    width: "double",
    height: "double",
  });
  const mouse = lib.func("CGEventCreateMouseEvent", "void *", [
    "void *",
    "int",
    point,
    "int",
  ]);
  const wheel = lib.func(
    "void *CGEventCreateScrollWheelEvent(void *, int, uint32_t, ...)",
  );
  const keyboard = lib.func(
    "void *CGEventCreateKeyboardEvent(void *, uint16_t, bool)",
  );
  const unicode = lib.func(
    "void CGEventKeyboardSetUnicodeString(void *, unsigned long, const void *)",
  );
  const flags = lib.func("void CGEventSetFlags(void *, uint64_t)");
  const field = lib.func(
    "void CGEventSetIntegerValueField(void *, int, int64_t)",
  );
  const post = lib.func("void CGEventPost(int, void *)");
  const release = lib.func("void CFRelease(void *)");
  const idle = lib.func(
    "double CGEventSourceSecondsSinceLastEventType(int, uint32_t)",
  );
  const copyWindowInfo = lib.func(
    "void *CGWindowListCopyWindowInfo(uint32_t, uint32_t)",
  );
  const rectFromDict = lib.func(
    "bool CGRectMakeWithDictionaryRepresentation(void *, _Out_ SkyCGRect *)",
  );
  const arrayCount = cf.func("long CFArrayGetCount(void *)");
  const arrayAt = cf.func("void *CFArrayGetValueAtIndex(void *, long)");
  const dictGet = cf.func("void *CFDictionaryGetValue(void *, void *)");
  const strCreate = cf.func(
    "void *CFStringCreateWithCString(void *, const char *, uint32_t)",
  );
  const strGet = cf.func(
    "bool CFStringGetCString(void *, _Out_ uint8_t *, long, uint32_t)",
  );
  const numGet = cf.func("bool CFNumberGetValue(void *, int, _Out_ int32_t *)");
  const kUTF8 = 0x08000100;
  const kInt32 = 3;
  const kOwner = strCreate(null, "kCGWindowOwnerName", kUTF8);
  const kPid = strCreate(null, "kCGWindowOwnerPID", kUTF8);
  const kLayer = strCreate(null, "kCGWindowLayer", kUTF8);
  const kBounds = strCreate(null, "kCGWindowBounds", kUTF8);
  const strBuf = Buffer.alloc(256);
  const emit = (e) => {
    post(0, e);
    release(e);
  };
  return {
    typing: () => idle(1, 10) < 0.032,
    windows() {
      let arr = null;
      try {
        // kCGWindowListOptionOnScreenOnly (1) | kCGWindowListExcludeDesktopElements (16)
        arr = copyWindowInfo(17, 0);
        if (!arr) return [];
        const count = arrayCount(arr);
        const list = [];
        const layerOut = [0];
        const pidOut = [0];
        for (let i = 0; i < count; i++) {
          const dict = arrayAt(arr, i);
          if (!dict) continue;
          const layerRef = dictGet(dict, kLayer);
          if (
            !layerRef ||
            !numGet(layerRef, kInt32, layerOut) ||
            layerOut[0] !== 0
          )
            continue;
          const boundsRef = dictGet(dict, kBounds);
          const rect = {};
          if (!boundsRef || !rectFromDict(boundsRef, rect)) continue;
          if (rect.width < 40 || rect.height < 40) continue;
          const pidRef = dictGet(dict, kPid);
          const pid = pidRef && numGet(pidRef, kInt32, pidOut) ? pidOut[0] : 0;
          const ownerRef = dictGet(dict, kOwner);
          let owner = "";
          if (ownerRef && strGet(ownerRef, strBuf, strBuf.length, kUTF8)) {
            const nul = strBuf.indexOf(0);
            owner = strBuf.toString("utf8", 0, nul >= 0 ? nul : strBuf.length);
          }
          list.push({
            owner,
            pid,
            bounds: {
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height,
            },
          });
        }
        return list;
      } catch {
        return [];
      } finally {
        if (arr) release(arr);
      }
    },
    move: (p) => emit(mouse(null, 5, p, 0)),
    click(p, button, count) {
      const right = button === "right";
      for (let i = 1; i <= count; i++)
        for (const type of right ? [3, 4] : [1, 2]) {
          const e = mouse(null, type, p, +right);
          field(e, 1, i);
          emit(e);
        }
    },
    async drag(from, to) {
      const pause = (ms) => new Promise((r) => setTimeout(r, ms));
      emit(mouse(null, 5, from, 0));
      await pause(15);
      emit(mouse(null, 1, from, 0));
      await pause(25);
      const steps = 14;
      for (let i = 1; i <= steps; i++) {
        const p = {
          x: Math.round(from.x + ((to.x - from.x) * i) / steps),
          y: Math.round(from.y + ((to.y - from.y) * i) / steps),
        };
        emit(mouse(null, 6, p, 0));
        await pause(12);
      }
      emit(mouse(null, 2, to, 0));
    },
    scroll: (dy) => emit(wheel(null, 0, 1, "int", -dy)),
    key(code, down, mask) {
      const e = keyboard(null, code, down);
      flags(e, mask);
      emit(e);
    },
    type(value) {
      for (const chunk of value.match(/.{1,12}/gsu) || []) {
        for (const down of [true, false]) {
          const e = keyboard(null, 0, down);
          flags(e, 0);
          unicode(e, chunk.length, Buffer.from(chunk, "utf16le"));
          emit(e);
        }
      }
    },
  };
}
function windows() {
  const lib = ffi.load("user32.dll");
  const move = lib.func("int SetCursorPos(int, int)");
  const mouse = lib.func(
    "void mouse_event(uint32_t, uint32_t, uint32_t, uint32_t, uintptr_t)",
  );
  const send = lib.func("uint32_t SendInput(uint32_t, const void *, int)");
  const active = lib.func("void *GetForegroundWindow()");
  const focus = lib.func("int SetForegroundWindow(void *)");
  const winRectStruct = ffi.struct("SkyWinRect", {
    left: "int32",
    top: "int32",
    right: "int32",
    bottom: "int32",
  });
  const getWindowRect = lib.func(
    "bool GetWindowRect(void *, _Out_ SkyWinRect *)",
  );
  const held = lib.func("int16_t GetAsyncKeyState(int)");
  function key(code, down, unicode = false) {
    const b = Buffer.alloc(40);
    b.writeUInt32LE(1);
    b.writeUInt16LE(code, unicode ? 10 : 8);
    b.writeUInt32LE((unicode ? 4 : 0) | (down ? 0 : 2), 12);
    if (!send(1, b, 40)) throw Error("Windows blocked input to this window.");
  }
  return {
    active,
    focus,
    windows() {
      try {
        const hwnd = active();
        if (!hwnd) return [];
        const rect = {};
        if (!getWindowRect(hwnd, rect)) return [];
        const width = rect.right - rect.left;
        const height = rect.bottom - rect.top;
        if (width < 40 || height < 40) return [];
        return [
          {
            owner: "",
            pid: 0,
            bounds: { x: rect.left, y: rect.top, width, height },
          },
        ];
      } catch {
        return [];
      }
    },
    typing: () => windowsTyping(held),
    move: (p) => {
      if (!move(p.x, p.y)) throw Error("Windows could not move the pointer.");
    },
    click(p, button, count) {
      const flag = button === "right" ? 8 : 2;
      for (let i = 0; i < count; i++) {
        mouse(flag, 0, 0, 0, 0);
        mouse(flag * 2, 0, 0, 0, 0);
      }
    },
    scroll: (dy) => mouse(2048, 0, 0, -dy >>> 0, 0),
    key: (code, down) => key(code, down),
    type(value) {
      for (let i = 0; i < value.length; i++)
        for (const down of [true, false]) key(value.charCodeAt(i), down, true);
    },
  };
}
const driver = mac ? quartz() : windows();
driver.press = (value) => {
  const normalized = normalizeShortcut(value, process.platform);
  const chord = normalized.split("+");
  const modifiers = {
    primary: 1 << 20,
    meta: 1 << 20,
    shift: 1 << 17,
    ctrl: 1 << 18,
    alt: 1 << 19,
  };
  if (
    chord.length > 5 ||
    chord.some(
      (k, i) =>
        !Object.hasOwn(keys, k) ||
        (i < chord.length - 1 && !Object.hasOwn(modifiers, k)),
    )
  )
    throw Error("Unsupported shortcut");
  let mask = 0;
  const held = [];
  try {
    for (const k of chord) {
      mask |= modifiers[k] || 0;
      driver.key(keys[k][mac ? 0 : 1], true, mask);
      held.unshift(k);
    }
  } finally {
    for (const k of held) {
      mask &= ~(modifiers[k] || 0);
      driver.key(keys[k][mac ? 0 : 1], false, mask);
    }
  }
};
driver.keys = keys;
module.exports = driver;
