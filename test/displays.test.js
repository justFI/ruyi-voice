const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const {
  sortDisplays,
  displayContainingPoint,
  findFrontmostWindowDisplay,
  parseDisplayTarget,
  resolveDisplayByTarget,
  matchCaptureSource,
  formatDisplaysSummary,
  DisplayTracker,
} = require("../app/displays");
const { mapNormalizedPoint, displayForCapture } = require("../app/coordinates");
const { validate } = require("../app/commands");
const { DeepSeek } = require("../app/deepseek");

const primaryDisplay = {
  id: 101,
  bounds: { x: 0, y: 0, width: 2560, height: 1440 },
};
const leftDisplay = {
  id: 202,
  bounds: { x: -2560, y: 0, width: 2560, height: 1440 },
};
const displays = [leftDisplay, primaryDisplay];

test("auto-follow selects secondary display with negative coordinates when frontmost app window lives there", () => {
  const tracker = new DisplayTracker();
  const windows = [
    // Own app window on primary must be ignored
    {
      owner: "Ruyi",
      pid: 999,
      bounds: { x: 1040, y: 12, width: 480, height: 94 },
    },
    // Chrome windows on left secondary display (-2560..0)
    {
      owner: "Google Chrome",
      pid: 6680,
      bounds: { x: -2560, y: 30, width: 2560, height: 1410 },
    },
    {
      owner: "Finder",
      pid: 120,
      bounds: { x: 100, y: 100, width: 1000, height: 800 },
    },
  ];

  const res = tracker.resolveTargetDisplay({
    displays,
    primaryDisplay,
    windows,
    frontAppName: "Google Chrome",
    frontAppPid: 6680,
    cursorPoint: { x: 1200, y: 600 }, // cursor still on primary
  });
  assert.equal(res.reason, "front_window");
  assert.equal(res.display.id, leftDisplay.id);

  // Normalized 0..1000 click maps onto negative coordinates on left secondary display
  const active = displayForCapture(
    displays,
    String(res.display.id),
    primaryDisplay,
  );
  assert.deepEqual(active.bounds, leftDisplay.bounds);
  const pt = mapNormalizedPoint({ x: 500, y: 500 }, active.bounds, null);
  assert.deepEqual(pt, { x: -1280, y: 720 });
});

test("falls back to cursor display when frontmost window cannot be found, then to primary", () => {
  const tracker = new DisplayTracker();

  // No matching window for front app -> falls back to cursor on left display
  const byCursor = tracker.resolveTargetDisplay({
    displays,
    primaryDisplay,
    windows: [],
    frontAppName: "UnknownApp",
    frontAppPid: 0,
    cursorPoint: { x: -800, y: 400 },
  });
  assert.equal(byCursor.reason, "cursor");
  assert.equal(byCursor.display.id, leftDisplay.id);

  // Own app in front with no cursor -> falls back to primary
  const byPrimary = tracker.resolveTargetDisplay({
    displays,
    primaryDisplay,
    windows: [
      {
        owner: "Electron",
        pid: 1,
        bounds: { x: -1000, y: 100, width: 480, height: 200 },
      },
    ],
    frontAppName: "Electron",
    frontAppPid: 1,
    cursorPoint: null,
  });
  assert.equal(byPrimary.reason, "primary");
  assert.equal(byPrimary.display.id, primaryDisplay.id);

  // Edge / slightly out-of-bounds cursor picks nearest display
  assert.equal(
    displayContainingPoint(displays, { x: -2600, y: 500 }, primaryDisplay).id,
    leftDisplay.id,
  );
  assert.equal(
    findFrontmostWindowDisplay(displays, [], { frontAppName: "Chrome" }),
    null,
  );
});

test("explicit switch_display locks view until app changes or tracker resets", () => {
  const tracker = new DisplayTracker();
  const ordered = sortDisplays(displays, primaryDisplay);
  assert.equal(ordered[0].id, primaryDisplay.id);
  assert.equal(ordered[1].id, leftDisplay.id);

  // Explicit switch to Display 2 ("2" or "left" or "next")
  assert.equal(
    resolveDisplayByTarget("left", displays, primaryDisplay, primaryDisplay.id)
      .id,
    leftDisplay.id,
  );
  const switched = tracker.switchTo("2", {
    displays,
    primaryDisplay,
    currentDisplayId: primaryDisplay.id,
    frontAppName: "Finder",
  });
  assert.equal(switched.display.id, leftDisplay.id);
  assert.equal(switched.index, 2);

  // Next frame with same frontApp (Finder still on primary) stays locked on Display 2!
  const windows = [
    {
      owner: "Finder",
      pid: 120,
      bounds: { x: 200, y: 100, width: 1000, height: 700 },
    },
    {
      owner: "Google Chrome",
      pid: 6680,
      bounds: { x: -2400, y: 50, width: 2000, height: 1200 },
    },
  ];
  const keptLock = tracker.resolveTargetDisplay({
    displays,
    primaryDisplay,
    windows,
    frontAppName: "Finder",
    frontAppPid: 120,
    cursorPoint: { x: 500, y: 500 },
  });
  assert.equal(keptLock.reason, "locked");
  assert.equal(keptLock.display.id, leftDisplay.id);

  // When a different app (e.g. Safari on primary) becomes frontmost, lock releases and follows it
  const windowsAfterOpen = [
    {
      owner: "Safari",
      pid: 555,
      bounds: { x: 100, y: 50, width: 1400, height: 900 },
    },
    ...windows,
  ];
  const followed = tracker.resolveTargetDisplay({
    displays,
    primaryDisplay,
    windows: windowsAfterOpen,
    frontAppName: "Safari",
    frontAppPid: 555,
    cursorPoint: { x: -1000, y: 500 },
  });
  assert.equal(followed.reason, "front_window");
  assert.equal(followed.display.id, primaryDisplay.id);

  // Explicit lock cleared by reset()
  tracker.switchTo("left", {
    displays,
    primaryDisplay,
    currentDisplayId: primaryDisplay.id,
    frontAppName: "Safari",
  });
  tracker.reset();
  const afterReset = tracker.resolveTargetDisplay({
    displays,
    primaryDisplay,
    windows: windowsAfterOpen,
    frontAppName: "Safari",
    frontAppPid: 555,
  });
  assert.equal(afterReset.reason, "front_window");
  assert.equal(afterReset.display.id, primaryDisplay.id);
});

test("matchCaptureSource selects desired display_id and gracefully falls back when missing", () => {
  const sources = [
    { id: "screen:101:0", display_id: "101" },
    { id: "screen:202:0", display_id: "202" },
  ];
  assert.equal(matchCaptureSource(sources, "202", "101").display_id, "202");
  assert.equal(matchCaptureSource(sources, 202, 101).display_id, "202");
  assert.equal(matchCaptureSource(sources, "999", "101").display_id, "101");
  assert.equal(
    matchCaptureSource([sources[1]], "999", "101").display_id,
    "202",
  );
  assert.equal(matchCaptureSource([], "202", "101"), null);
});

test("formatDisplaysSummary is empty for single display and lists displays + visible apps for multi-display", () => {
  assert.equal(
    formatDisplaysSummary({
      displays: [primaryDisplay],
      primaryDisplay,
      activeDisplayId: primaryDisplay.id,
      windows: [],
    }),
    "",
  );

  const summary = formatDisplaysSummary({
    displays,
    primaryDisplay,
    activeDisplayId: leftDisplay.id,
    windows: [
      {
        owner: "Ruyi",
        pid: 1,
        bounds: { x: 1000, y: 20, width: 480, height: 94 },
      },
      {
        owner: "Google Chrome",
        pid: 6680,
        bounds: { x: -2400, y: 40, width: 2200, height: 1300 },
      },
      {
        owner: "Finder",
        pid: 120,
        bounds: { x: 200, y: 200, width: 900, height: 700 },
      },
    ],
  });
  assert.match(summary, /this screenshot is Display 2/);
  assert.match(
    summary,
    /Display 1 \(primary\): 2560x1440 at \(0,0\) — visible apps: Finder/,
  );
  assert.match(
    summary,
    /Display 2 \(ACTIVE\): 2560x1440 at \(-2560,0\) — visible apps: Google Chrome/,
  );
  assert.ok(!summary.includes("Ruyi"));
  assert.match(summary, /switch_display/);
});

test("switch_display validation, DeepSeek step normalization, and screenContext injection work end-to-end", async () => {
  assert.deepEqual(parseDisplayTarget("2"), { kind: "index", index: 2 });
  assert.deepEqual(parseDisplayTarget("左屏"), {
    kind: "direction",
    dir: "left",
  });
  assert.deepEqual(parseDisplayTarget("副屏"), { kind: "secondary" });
  assert.equal(parseDisplayTarget("invalid-screen-xyz"), null);

  assert.deepEqual(validate([{ action: "switch_display", text: "2" }]), [
    { action: "switch_display", text: "2" },
  ]);
  assert.throws(
    () => validate([{ action: "switch_display", text: "banana" }]),
    /Invalid display target/,
  );

  const seen = [];
  const actions = [];
  const responses = [
    {
      choices: [
        {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [
              {
                id: "call_sw",
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify({
                    doing: "正在切换到副屏查看 Chrome",
                    steps: [{ action: "switch_display", display: 2 }],
                  }),
                },
              },
            ],
          },
        },
      ],
    },
    {
      choices: [
        { message: { role: "assistant", content: "已看到副屏上的 Chrome。" } },
      ],
    },
  ];

  const bot = new DeepSeek(
    "sk-test",
    {
      model: "deepseek-flash",
      preferences: "",
      language: "zh-Hans",
      arm() {},
      cancel() {},
      status() {},
      trace() {},
      frame: async () => "data:image/jpeg;base64,SCREEN",
      activeApp: async () => "Google Chrome",
      screenContext: async () =>
        formatDisplaysSummary({
          displays,
          primaryDisplay,
          activeDisplayId: primaryDisplay.id,
          windows: [
            {
              owner: "Google Chrome",
              pid: 6680,
              bounds: { x: -2400, y: 40, width: 2200, height: 1300 },
            },
          ],
        }),
      act: async (steps) => {
        actions.push(steps);
        return "Switched to Display 2/2";
      },
      done() {},
      error: (err) => assert.fail("Unexpected error: " + err),
    },
    async (_, init) => {
      seen.push(JSON.parse(init.body));
      return new Response(JSON.stringify(responses.shift()), { status: 200 });
    },
  );

  await bot.ask("帮我清理 Chrome 不活跃的标签页");
  assert.equal(actions.length, 1);
  assert.equal(actions[0][0].action, "switch_display");
  assert.equal(actions[0][0].text, "2");
  assert.match(
    JSON.stringify(seen[0].messages),
    /Multi-display layout.*Google Chrome/s,
  );
  bot.close();
});

test("bar.js detaches track.onended before releasing/switching display stream so switching never triggers stop", () => {
  const barSrc = fs.readFileSync(path.join(__dirname, "../app/bar.js"), "utf8");
  const releaseFn =
    /function release\(\) \{[\s\S]*?\n\}/.exec(barSrc)?.[0] || "";
  assert.ok(releaseFn, "release() must exist in bar.js");
  assert.ok(
    releaseFn.includes("t.onended = null"),
    "release() must clear onended before stopping tracks",
  );
  assert.ok(
    releaseFn.indexOf("t.onended = null") < releaseFn.indexOf("t.stop()"),
    "t.onended = null must happen before t.stop()",
  );

  const captureFn =
    /function capture\(\) \{[\s\S]*?\n\}/.exec(barSrc)?.[0] || "";
  assert.ok(
    captureFn.includes('if (display === s) sky.send("stop")'),
    "capture() onended handler must guard against replaced streams",
  );

  const mediaFn =
    /async function media\(kind, arg\) \{[\s\S]*?await capture\(\);/.exec(
      barSrc,
    )?.[0] || "";
  assert.ok(
    mediaFn.includes("if (arg?.switchDisplay) release()"),
    "media() must release old stream cleanly when switchDisplay is requested",
  );

  // Also verify native.windows() works safely on darwin/win32 without throwing
  if (process.platform === "darwin" || process.platform === "win32") {
    const nativeDriver = require("../app/native");
    assert.equal(typeof nativeDriver.windows, "function");
    const list = nativeDriver.windows();
    assert.ok(Array.isArray(list));
  }
});
