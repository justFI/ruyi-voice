const test = require("node:test");
const assert = require("node:assert/strict");
const native = require("../app/native");
const { runNonStealClick } = native;

function makeDriver(overrides = {}) {
  const calls = [];
  const driver = {
    pressAt(x, y) {
      calls.push(["pressAt", x, y]);
      return false;
    },
    cursorPosition() {
      calls.push(["cursorPosition"]);
      return { x: 10, y: 20 };
    },
    click(p, button, count) {
      calls.push(["click", p, button, count]);
    },
    warp(x, y) {
      calls.push(["warp", x, y]);
      return true;
    },
    ...overrides,
  };
  return { driver, calls };
}

test("Tier 1 AX press succeeds without moving cursor or calling click/warp", () => {
  const { driver, calls } = makeDriver({
    pressAt(x, y) {
      calls.push(["pressAt", x, y]);
      return true;
    },
  });
  const res = runNonStealClick(driver, 300, 400);
  assert.deepEqual(res, { ok: true, method: "ax" });
  assert.deepEqual(calls, [["pressAt", 300, 400]]);
});

test("double-click skips pressAt and uses save -> click -> warp restore", () => {
  const { driver, calls } = makeDriver({
    pressAt() {
      throw Error("pressAt should not be called for double-click");
    },
  });
  const res = runNonStealClick(driver, 120, 240, { count: 2 });
  assert.deepEqual(res, { ok: true, method: "warp-restore" });
  assert.deepEqual(calls, [
    ["cursorPosition"],
    ["click", { x: 120, y: 240 }, "left", 2],
    ["warp", 10, 20],
  ]);
});

test("right-click skips pressAt and uses save -> click -> warp restore", () => {
  const { driver, calls } = makeDriver({
    pressAt() {
      throw Error("pressAt should not be called for right-click");
    },
  });
  const res = runNonStealClick(driver, 50, 60, { button: "right" });
  assert.deepEqual(res, { ok: true, method: "warp-restore" });
  assert.deepEqual(calls, [
    ["cursorPosition"],
    ["click", { x: 50, y: 60 }, "right", 1],
    ["warp", 10, 20],
  ]);
});

test("allowAX=false skips pressAt and falls back to save -> click -> warp restore", () => {
  const { driver, calls } = makeDriver();
  const res = runNonStealClick(driver, 80, 90, { allowAX: false });
  assert.deepEqual(res, { ok: true, method: "warp-restore" });
  assert.deepEqual(calls, [
    ["cursorPosition"],
    ["click", { x: 80, y: 90 }, "left", 1],
    ["warp", 10, 20],
  ]);
});

test("falls back to save -> click -> warp restore when pressAt returns false", () => {
  const { driver, calls } = makeDriver();
  const res = runNonStealClick(driver, 500, 600);
  assert.deepEqual(res, { ok: true, method: "warp-restore" });
  assert.deepEqual(calls, [
    ["pressAt", 500, 600],
    ["cursorPosition"],
    ["click", { x: 500, y: 600 }, "left", 1],
    ["warp", 10, 20],
  ]);
});

test("safely falls back to save -> click -> warp restore when pressAt throws", () => {
  const { driver, calls } = makeDriver({
    pressAt(x, y) {
      calls.push(["pressAt", x, y]);
      throw Error("AX permission denied");
    },
  });
  const res = runNonStealClick(driver, 210, 310);
  assert.deepEqual(res, { ok: true, method: "warp-restore" });
  assert.deepEqual(calls, [
    ["pressAt", 210, 310],
    ["cursorPosition"],
    ["click", { x: 210, y: 310 }, "left", 1],
    ["warp", 10, 20],
  ]);
});

test("returns hardware method when cursor restore is unavailable or no-op", () => {
  const noCursor = makeDriver({
    cursorPosition() {
      return null;
    },
  });
  assert.deepEqual(runNonStealClick(noCursor.driver, 40, 50), {
    ok: true,
    method: "hardware",
  });
  assert.deepEqual(noCursor.calls, [
    ["pressAt", 40, 50],
    ["click", { x: 40, y: 50 }, "left", 1],
  ]);

  const noopWarp = makeDriver({
    warp() {
      return false;
    },
  });
  assert.deepEqual(runNonStealClick(noopWarp.driver, 40, 50), {
    ok: true,
    method: "hardware",
  });
});

test("restores cursor even if click throws", () => {
  const { driver, calls } = makeDriver({
    click() {
      calls.push(["click"]);
      throw Error("click failed");
    },
  });
  assert.throws(() => runNonStealClick(driver, 75, 85), /click failed/);
  assert.deepEqual(calls, [
    ["pressAt", 75, 85],
    ["cursorPosition"],
    ["click"],
    ["warp", 10, 20],
  ]);
});

test("native module keeps legacy exports and exposes non-steal APIs", () => {
  for (const fn of [
    "move",
    "click",
    "scroll",
    "type",
    "press",
    "typing",
    "windows",
    "pressAt",
    "setValueAt",
    "cursorPosition",
    "warp",
    "clickWithoutSteal",
    "runNonStealClick",
  ]) {
    assert.equal(typeof native[fn], "function", `missing export: ${fn}`);
  }
  assert.equal(typeof native.keys, "object");
  const pos = native.cursorPosition();
  if (pos !== null) {
    assert.equal(typeof pos.x, "number");
    assert.equal(typeof pos.y, "number");
    assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.y));
  }
  assert.equal(native.pressAt(Number.NaN, 0), false);
  assert.equal(native.setValueAt(Number.NaN, 0, "hi"), false);
  assert.equal(native.warp(Number.NaN, 0), false);
  assert.equal(typeof native.listElements, "function");
  assert.equal(typeof native.formatElementsSummary, "function");
  assert.deepEqual(native.listElements(0), []);
  assert.deepEqual(native.listElements(-1), []);
  assert.deepEqual(native.listElements(null), []);
});

test("formatElementsSummary filters bounds, normalizes 0..1000 center, and formats lines", () => {
  const bounds = { x: 100, y: 200, width: 1000, height: 1000 };
  const elements = [
    // Center: (1012, 1045) -> offset (912, 845) -> @(912, 845)
    { role: "AXButton", title: "发送", x: 962, y: 1025, w: 100, h: 40 },
    // Center: (600, 1045) -> offset (500, 845) -> @(500, 845)
    { role: "AXTextField", title: "输入框", x: 400, y: 1025, w: 400, h: 40 },
    // Outside bounds (left of bounds.x)
    { role: "AXButton", title: "隐藏按钮", x: 0, y: 500, w: 40, h: 40 },
    // Outside bounds (below bounds.y + bounds.height)
    { role: "AXLink", title: "底部链接", x: 500, y: 1250, w: 80, h: 20 },
    // Invalid empty title
    { role: "AXButton", title: "   ", x: 200, y: 300, w: 50, h: 20 },
  ];
  const out = native.formatElementsSummary(elements, bounds);
  assert.equal(
    out,
    [
      "Interactive UI elements in active window (normalized 0..1000 center):",
      '- [Button] "发送" @(912, 845)',
      '- [TextField] "输入框" @(500, 845)',
    ].join("\n"),
  );
});

test("formatElementsSummary enforces maxItems cap", () => {
  const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
  const elements = Array.from({ length: 10 }, (_, i) => ({
    role: "AXButton",
    title: `Btn ${i}`,
    x: i * 50,
    y: 100,
    w: 40,
    h: 20,
  }));
  const out = native.formatElementsSummary(elements, bounds, 3);
  const lines = out.split("\n");
  assert.equal(lines.length, 4);
  assert.equal(lines[1], '- [Button] "Btn 0" @(20, 110)');
  assert.equal(lines[3], '- [Button] "Btn 2" @(120, 110)');
  assert.equal(native.formatElementsSummary(elements, bounds, 0), "");
});

test("formatElementsSummary returns empty string on empty or invalid input", () => {
  const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
  assert.equal(native.formatElementsSummary([], bounds), "");
  assert.equal(native.formatElementsSummary(null, bounds), "");
  assert.equal(
    native.formatElementsSummary(
      [{ role: "AXButton", title: "OK", x: 10, y: 10, w: 40, h: 20 }],
      null,
    ),
    "",
  );
  assert.equal(
    native.formatElementsSummary(
      [{ role: "AXButton", title: "OK", x: 10, y: 10, w: 40, h: 20 }],
      { x: 0, y: 0, width: 0, height: 100 },
    ),
    "",
  );
  assert.equal(
    native.formatElementsSummary(
      [
        {
          role: "AXButton",
          title: "Offscreen",
          x: 2000,
          y: 2000,
          w: 40,
          h: 20,
        },
      ],
      bounds,
    ),
    "",
  );
});
