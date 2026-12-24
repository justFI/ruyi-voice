// Bind once. No shell or helper process on the input path.
const { windowsTyping } = require("./input-guard");
const { normalizeShortcut } = require("./commands");
const mac = process.platform === "darwin";
const win = process.platform === "win32";
const ffi = mac || win ? require("koffi") : null;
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
  const pairStruct = ffi.struct("SkyPair", { a: "double", b: "double" });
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
  const strLen = cf.func("long CFStringGetLength(void *)");
  const cfGetTypeID = cf.func("unsigned long CFGetTypeID(void *)");
  const cfStringGetTypeID = cf.func("unsigned long CFStringGetTypeID()");
  const cfArrayGetTypeID = cf.func("unsigned long CFArrayGetTypeID()");
  const numGet = cf.func("bool CFNumberGetValue(void *, int, _Out_ int32_t *)");
  const axCreateSystemWide = lib.func("void *AXUIElementCreateSystemWide()");
  const axCreateApplication = lib.func(
    "void *AXUIElementCreateApplication(int)",
  );
  const axElementAtPosition = lib.func(
    "int AXUIElementCopyElementAtPosition(void *, float, float, _Out_ void **)",
  );
  const axPerformAction = lib.func(
    "int AXUIElementPerformAction(void *, void *)",
  );
  const axCopyAttributeValue = lib.func(
    "int AXUIElementCopyAttributeValue(void *, void *, _Out_ void **)",
  );
  const axSetAttributeValue = lib.func(
    "int AXUIElementSetAttributeValue(void *, void *, void *)",
  );
  const axValueGetValue = lib.func(
    "bool AXValueGetValue(void *, int, _Out_ SkyPair *)",
  );
  const axValueGetTypeID = lib.func("unsigned long AXValueGetTypeID()");
  const createEvent = lib.func("void *CGEventCreate(void *)");
  const eventLocation = lib.func("CGEventGetLocation", point, ["void *"]);
  const warpCursor = lib.func("CGWarpMouseCursorPosition", "int", [point]);
  const kUTF8 = 0x08000100;
  const kInt32 = 3;
  const kAXValueTypeCGPoint = 1;
  const kAXValueTypeCGSize = 2;
  const cfStringTypeID = cfStringGetTypeID();
  const cfArrayTypeID = cfArrayGetTypeID();
  const axValueTypeID = axValueGetTypeID();
  const kOwner = strCreate(null, "kCGWindowOwnerName", kUTF8);
  const kPid = strCreate(null, "kCGWindowOwnerPID", kUTF8);
  const kLayer = strCreate(null, "kCGWindowLayer", kUTF8);
  const kBounds = strCreate(null, "kCGWindowBounds", kUTF8);
  const kAXPress = strCreate(null, "AXPress", kUTF8);
  const kAXParent = strCreate(null, "AXParent", kUTF8);
  const kAXValue = strCreate(null, "AXValue", kUTF8);
  const kAXFocusedWindow = strCreate(null, "AXFocusedWindow", kUTF8);
  const kAXMainWindow = strCreate(null, "AXMainWindow", kUTF8);
  const kAXWindows = strCreate(null, "AXWindows", kUTF8);
  const kAXChildren = strCreate(null, "AXChildren", kUTF8);
  const kAXRole = strCreate(null, "AXRole", kUTF8);
  const kAXTitle = strCreate(null, "AXTitle", kUTF8);
  const kAXDescription = strCreate(null, "AXDescription", kUTF8);
  const kAXPlaceholderValue = strCreate(null, "AXPlaceholderValue", kUTF8);
  const kAXPosition = strCreate(null, "AXPosition", kUTF8);
  const kAXSize = strCreate(null, "AXSize", kUTF8);
  const strBuf = Buffer.alloc(256);
  const axStrBuf = Buffer.alloc(1024);
  const pressableRoles = new Set([
    "AXButton",
    "AXMenuItem",
    "AXCheckBox",
    "AXRadioButton",
  ]);
  const interactiveRoles = new Set([
    "AXButton",
    "AXTextField",
    "AXTextArea",
    "AXLink",
    "AXMenuItem",
    "AXPopUpButton",
    "AXCheckBox",
    "AXRadioButton",
    "AXComboBox",
    "AXTab",
    "AXSearchField",
  ]);
  const inputRoles = new Set(["AXTextField", "AXTextArea", "AXSearchField"]);
  const readAxString = (el, attr, maxLen = 256) => {
    const out = [null];
    let ref = null;
    try {
      if (axCopyAttributeValue(el, attr, out) !== 0 || !out[0]) return "";
      ref = out[0];
      if (cfGetTypeID(ref) !== cfStringTypeID) return "";
      const len = strLen(ref);
      if (len <= 0 || len > maxLen) return "";
      const needed = len * 4 + 1;
      const buf = needed <= axStrBuf.length ? axStrBuf : Buffer.alloc(needed);
      if (!strGet(ref, buf, buf.length, kUTF8)) return "";
      const nul = buf.indexOf(0);
      return buf
        .toString("utf8", 0, nul >= 0 ? nul : buf.length)
        .replace(/\s+/g, " ")
        .trim();
    } catch {
      return "";
    } finally {
      if (ref) {
        try {
          release(ref);
        } catch {}
      }
    }
  };
  const readAxPair = (el, attr, type) => {
    const out = [null];
    let ref = null;
    try {
      if (axCopyAttributeValue(el, attr, out) !== 0 || !out[0]) return null;
      ref = out[0];
      if (cfGetTypeID(ref) !== axValueTypeID) return null;
      const pair = {};
      if (!axValueGetValue(ref, type, pair)) return null;
      if (!Number.isFinite(pair.a) || !Number.isFinite(pair.b)) return null;
      return pair;
    } catch {
      return null;
    } finally {
      if (ref) {
        try {
          release(ref);
        } catch {}
      }
    }
  };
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
    pressAt(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      const refs = [];
      try {
        const sys = axCreateSystemWide();
        if (!sys) return false;
        refs.push(sys);
        const out = [null];
        const err = axElementAtPosition(sys, x, y, out);
        if (out[0]) refs.push(out[0]);
        if (err !== 0 || !out[0]) return false;
        let cur = out[0];
        const tryPress = (el) => {
          const role = readAxString(el, kAXRole, 64);
          if (!pressableRoles.has(role)) return false;
          return axPerformAction(el, kAXPress) === 0;
        };
        if (tryPress(cur)) return true;
        for (let depth = 0; depth < 2; depth++) {
          const parentOut = [null];
          const pErr = axCopyAttributeValue(cur, kAXParent, parentOut);
          if (parentOut[0]) refs.push(parentOut[0]);
          if (pErr !== 0 || !parentOut[0]) break;
          cur = parentOut[0];
          if (tryPress(cur)) return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        for (const ref of refs) {
          try {
            if (ref) release(ref);
          } catch {}
        }
      }
    },
    setValueAt(x, y, text) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      const refs = [];
      try {
        const sys = axCreateSystemWide();
        if (!sys) return false;
        refs.push(sys);
        const out = [null];
        const err = axElementAtPosition(sys, x, y, out);
        if (out[0]) refs.push(out[0]);
        if (err !== 0 || !out[0]) return false;
        const val = strCreate(null, String(text ?? ""), kUTF8);
        if (!val) return false;
        refs.push(val);
        if (axSetAttributeValue(out[0], kAXValue, val) === 0) return true;
        const parentOut = [null];
        const pErr = axCopyAttributeValue(out[0], kAXParent, parentOut);
        if (parentOut[0]) refs.push(parentOut[0]);
        if (pErr === 0 && parentOut[0]) {
          if (axSetAttributeValue(parentOut[0], kAXValue, val) === 0)
            return true;
        }
        return false;
      } catch {
        return false;
      } finally {
        for (const ref of refs) {
          try {
            if (ref) release(ref);
          } catch {}
        }
      }
    },
    cursorPosition() {
      let ev = null;
      try {
        ev = createEvent(null);
        if (!ev) return null;
        const loc = eventLocation(ev);
        if (!loc || !Number.isFinite(loc.x) || !Number.isFinite(loc.y))
          return null;
        return { x: loc.x, y: loc.y };
      } catch {
        return null;
      } finally {
        if (ev) {
          try {
            release(ev);
          } catch {}
        }
      }
    },
    warp(x, y) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      try {
        return warpCursor({ x, y }) === 0;
      } catch {
        return false;
      }
    },
    listElements(pid, opts = {}) {
      if (!Number.isFinite(pid) || pid <= 0) return [];
      const options = opts || {};
      const maxElements = options.maxElements ?? 50;
      const maxDepth = options.maxDepth ?? 8;
      const maxVisited = options.maxVisited ?? 350;
      const timeoutMs = options.timeoutMs ?? 120;
      if (maxElements <= 0 || maxVisited <= 0 || timeoutMs <= 0) return [];
      const owned = [];
      const start = Date.now();
      try {
        const app = axCreateApplication(Math.trunc(pid));
        if (!app) return [];
        owned.push(app);
        let rootWin = null;
        for (const winAttr of [kAXFocusedWindow, kAXMainWindow]) {
          const out = [null];
          if (axCopyAttributeValue(app, winAttr, out) === 0 && out[0]) {
            owned.push(out[0]);
            rootWin = out[0];
            break;
          }
        }
        if (!rootWin) {
          const winsOut = [null];
          if (
            axCopyAttributeValue(app, kAXWindows, winsOut) === 0 &&
            winsOut[0]
          ) {
            owned.push(winsOut[0]);
            if (
              cfGetTypeID(winsOut[0]) === cfArrayTypeID &&
              arrayCount(winsOut[0]) > 0
            ) {
              rootWin = arrayAt(winsOut[0], 0);
            }
          }
        }
        if (!rootWin) return [];
        const results = [];
        const queue = [{ el: rootWin, depth: 0 }];
        let head = 0;
        let visited = 0;
        while (
          head < queue.length &&
          results.length < maxElements &&
          visited < maxVisited
        ) {
          if (Date.now() - start >= timeoutMs) break;
          const { el, depth } = queue[head++];
          visited++;
          const role = readAxString(el, kAXRole, 64);
          if (interactiveRoles.has(role)) {
            let title =
              readAxString(el, kAXTitle, 256) ||
              readAxString(el, kAXDescription, 256) ||
              readAxString(el, kAXPlaceholderValue, 256) ||
              readAxString(el, kAXValue, 80);
            if (!title && inputRoles.has(role)) title = "输入框";
            if (title) {
              const pos = readAxPair(el, kAXPosition, kAXValueTypeCGPoint);
              const size = readAxPair(el, kAXSize, kAXValueTypeCGSize);
              if (pos && size && size.a >= 4 && size.b >= 4) {
                results.push({
                  role,
                  title: title.slice(0, 50),
                  x: Math.round(pos.a),
                  y: Math.round(pos.b),
                  w: Math.round(size.a),
                  h: Math.round(size.b),
                });
              }
            }
          }
          if (
            results.length >= maxElements ||
            visited >= maxVisited ||
            depth >= maxDepth ||
            queue.length >= maxVisited
          ) {
            continue;
          }
          const childrenOut = [null];
          if (
            axCopyAttributeValue(el, kAXChildren, childrenOut) === 0 &&
            childrenOut[0]
          ) {
            const childrenArr = childrenOut[0];
            owned.push(childrenArr);
            if (cfGetTypeID(childrenArr) === cfArrayTypeID) {
              const count = arrayCount(childrenArr);
              for (let i = 0; i < count && queue.length < maxVisited; i++) {
                const child = arrayAt(childrenArr, i);
                if (child) queue.push({ el: child, depth: depth + 1 });
              }
            }
          }
        }
        return results;
      } catch {
        return [];
      } finally {
        for (let i = owned.length - 1; i >= 0; i--) {
          try {
            if (owned[i]) release(owned[i]);
          } catch {}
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
  const winPointStruct = ffi.struct("SkyWinPoint", {
    x: "int32",
    y: "int32",
  });
  const getCursorPos = lib.func("bool GetCursorPos(_Out_ SkyWinPoint *)");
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
    pressAt: () => false,
    setValueAt: () => false,
    cursorPosition() {
      try {
        const p = {};
        if (!getCursorPos(p)) return null;
        return { x: p.x, y: p.y };
      } catch {
        return null;
      }
    },
    warp: () => false,
    listElements: () => [],
  };
}
function unsupported() {
  const fail = () => {
    throw Error("Native input is unavailable on this platform.");
  };
  return {
    windows: () => [],
    typing: () => false,
    move: fail,
    click: fail,
    scroll: fail,
    key: fail,
    type: fail,
    pressAt: () => false,
    setValueAt: () => false,
    cursorPosition: () => null,
    warp: () => false,
    listElements: () => [],
  };
}
function formatElementsSummary(elements, bounds, maxItems = 35) {
  if (!Array.isArray(elements) || elements.length === 0) return "";
  if (
    !bounds ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height) ||
    bounds.width <= 0 ||
    bounds.height <= 0
  ) {
    return "";
  }
  const limit = Number.isFinite(maxItems) ? Math.floor(maxItems) : 35;
  if (limit <= 0) return "";
  const minX = bounds.x;
  const maxX = bounds.x + bounds.width;
  const minY = bounds.y;
  const maxY = bounds.y + bounds.height;
  const lines = [];
  for (const el of elements) {
    if (lines.length >= limit) break;
    if (!el || typeof el !== "object") continue;
    if (
      !Number.isFinite(el.x) ||
      !Number.isFinite(el.y) ||
      !Number.isFinite(el.w) ||
      !Number.isFinite(el.h) ||
      el.w <= 0 ||
      el.h <= 0
    ) {
      continue;
    }
    const centerX = el.x + el.w / 2;
    const centerY = el.y + el.h / 2;
    if (centerX < minX || centerX > maxX || centerY < minY || centerY > maxY) {
      continue;
    }
    const title = String(el.title ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 50);
    if (!title) continue;
    const roleLabel =
      String(el.role || "Element")
        .replace(/^AX/, "")
        .trim() || "Element";
    const cx = Math.max(
      0,
      Math.min(1000, Math.round(((centerX - minX) / bounds.width) * 1000)),
    );
    const cy = Math.max(
      0,
      Math.min(1000, Math.round(((centerY - minY) / bounds.height) * 1000)),
    );
    lines.push(`- [${roleLabel}] "${title}" @(${cx}, ${cy})`);
  }
  if (lines.length === 0) return "";
  return `Interactive UI elements in active window (normalized 0..1000 center):\n${lines.join("\n")}`;
}
function runNonStealClick(target, x, y, opts = {}) {
  const {
    button = "left",
    count = 1,
    allowAX = true,
    deferRestore = false,
  } = opts || {};
  if (
    allowAX &&
    button === "left" &&
    count === 1 &&
    typeof target.pressAt === "function"
  ) {
    try {
      if (target.pressAt(x, y)) return { ok: true, method: "ax" };
    } catch {
      // Fall back to hardware click + cursor restore on any AX error.
    }
  }
  let prev = null;
  if (typeof target.cursorPosition === "function") {
    try {
      prev = target.cursorPosition();
    } catch {
      prev = null;
    }
  }
  let restored = false;
  const restore = () => {
    if (
      prev &&
      Number.isFinite(prev.x) &&
      Number.isFinite(prev.y) &&
      typeof target.warp === "function"
    ) {
      try {
        return target.warp(prev.x, prev.y) !== false;
      } catch {
        return false;
      }
    }
    return false;
  };
  try {
    if (typeof target.move === "function") target.move({ x, y });
    target.click({ x, y }, button, count);
  } finally {
    if (!deferRestore) {
      restored = restore();
    }
  }
  if (deferRestore) {
    return {
      ok: true,
      method:
        prev && typeof target.warp === "function" ? "warp-restore" : "hardware",
      restore,
    };
  }
  return { ok: true, method: restored ? "warp-restore" : "hardware" };
}
const driver = mac ? quartz() : win ? windows() : unsupported();
driver.clickWithoutSteal = (x, y, opts) => runNonStealClick(driver, x, y, opts);
driver.runNonStealClick = runNonStealClick;
driver.formatElementsSummary = formatElementsSummary;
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
