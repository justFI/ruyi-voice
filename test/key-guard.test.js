const assert = require("node:assert/strict");
const test = require("node:test");

const {
  DEFAULT_SUPPRESS_MS,
  DEFAULT_REWATCH_DELAY_MS,
  matchedStopShortcuts,
  SelfKeyGuard,
} = require("../app/key-guard");

function createFakeClock(start = 10_000) {
  let time = start;
  let nextId = 1;
  const timers = new Map();

  return {
    now: () => time,
    setTimer(fn, ms) {
      const id = nextId++;
      timers.set(id, { at: time + ms, fn });
      return id;
    },
    clearTimer(id) {
      timers.delete(id);
    },
    advance(ms) {
      time += ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= time)
          .sort((a, b) => a[1].at - b[1].at);
        if (!due.length) break;
        const [id, entry] = due[0];
        timers.delete(id);
        entry.fn();
      }
    },
    pendingCount: () => timers.size,
  };
}

test("matchedStopShortcuts detects Escape and Control+C variants accurately", () => {
  assert.deepEqual(matchedStopShortcuts("escape", "darwin"), ["Escape"]);
  assert.deepEqual(matchedStopShortcuts("Esc", "darwin"), ["Escape"]);
  assert.deepEqual(matchedStopShortcuts("ctrl+c", "darwin"), ["Control+C"]);
  assert.deepEqual(matchedStopShortcuts("Control + C", "darwin"), [
    "Control+C",
  ]);
  assert.deepEqual(matchedStopShortcuts("primary+c", "darwin"), []);
  assert.deepEqual(matchedStopShortcuts("primary+c", "linux"), ["Control+C"]);
  assert.deepEqual(matchedStopShortcuts("primary+c", "win32"), ["Control+C"]);
  assert.deepEqual(matchedStopShortcuts("enter", "darwin"), []);
});

test("suppresses shortcut callbacks within self-key window and allows normal stop after window expires", () => {
  const clock = createFakeClock();
  const guard = new SelfKeyGuard({
    suppressMs: 300,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  // Before any self-key press, shortcuts are never ignored
  assert.equal(guard.shouldIgnore("Escape"), false);
  assert.equal(guard.shouldIgnore("Control+C"), false);

  // Marking Escape suppresses only Escape for 300ms
  guard.markSelfKey("Escape");
  assert.equal(guard.shouldIgnore("Escape"), true);
  assert.equal(guard.shouldIgnore("Control+C"), false);

  clock.advance(299);
  assert.equal(guard.shouldIgnore("Escape"), true);

  // Once window expires, Escape works normally again
  clock.advance(1);
  assert.equal(guard.shouldIgnore("Escape"), false);

  // Same for Control+C
  guard.markSelfKey("Control+C");
  assert.equal(guard.shouldIgnore("Control+C"), true);
  clock.advance(300);
  assert.equal(guard.shouldIgnore("Control+C"), false);
});

test("runProtectedPress delays shortcut re-registration and suppresses synthesized Escape and Ctrl+C", async () => {
  const clock = createFakeClock();
  const guard = new SelfKeyGuard({
    suppressMs: DEFAULT_SUPPRESS_MS,
    rewatchDelayMs: DEFAULT_REWATCH_DELAY_MS,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  const registered = new Set(["Escape", "Control+C"]);
  const stops = [];
  let busy = true;
  let voice = false;
  let epoch = 1;
  const token = epoch;

  const watchEscape = () => {
    if (guard.hasPendingRewatch("Escape")) return;
    registered.add("Escape");
  };
  const watchCtrlC = () => {
    if (guard.hasPendingRewatch("Control+C")) return;
    registered.add("Control+C");
  };
  const fireGlobalShortcut = (key) => {
    if (!registered.has(key)) return;
    if (guard.shouldIgnore(key)) return;
    stops.push(key);
  };

  let pressed = 0;
  await guard.runProtectedPress(
    "escape",
    async () => {
      assert.equal(registered.has("Escape"), false);
      assert.equal(registered.has("Control+C"), true);
      pressed++;
      clock.advance(20);
    },
    {
      isRegistered: (k) => registered.has(k),
      unregister: (k) => registered.delete(k),
      rewatch: { Escape: watchEscape, "Control+C": watchCtrlC },
      shouldRewatch: {
        Escape: () => token === epoch && (busy || voice),
        "Control+C": () => token === epoch && busy,
      },
    },
  );

  assert.equal(pressed, 1);
  // Not re-registered synchronously in the same JS tick!
  assert.equal(registered.has("Escape"), false);
  assert.equal(guard.hasPendingRewatch("Escape"), true);

  // An early watchEscape() call during cooldown does not re-register prematurely
  watchEscape();
  assert.equal(registered.has("Escape"), false);

  // Synthesized Escape arriving at +50ms is neither caught nor triggers stop
  clock.advance(50);
  fireGlobalShortcut("Escape");
  assert.deepEqual(stops, []);

  // At +150ms total after press, Escape is re-registered automatically
  clock.advance(100);
  assert.equal(registered.has("Escape"), true);
  assert.equal(guard.hasPendingRewatch("Escape"), false);

  // Late synthesized Escape arriving at +200ms (still within 300ms window) is STILL ignored
  clock.advance(50);
  fireGlobalShortcut("Escape");
  assert.deepEqual(stops, []);

  // Real user Escape after 300ms window stops normally
  clock.advance(100);
  fireGlobalShortcut("Escape");
  assert.deepEqual(stops, ["Escape"]);
});

test("stop/cancel clears pending rewatch timers and never re-registers shortcuts after stopping", async () => {
  const clock = createFakeClock();
  const guard = new SelfKeyGuard({
    suppressMs: 300,
    rewatchDelayMs: 150,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  const registered = new Set(["Escape", "Control+C"]);
  let busy = true;
  let epoch = 1;
  const token = epoch;

  await guard.runProtectedPress("ctrl+c", async () => {}, {
    isRegistered: (k) => registered.has(k),
    unregister: (k) => registered.delete(k),
    rewatch: {
      "Control+C": () => registered.add("Control+C"),
    },
    shouldRewatch: {
      "Control+C": () => token === epoch && busy,
    },
  });

  assert.equal(registered.has("Control+C"), false);
  assert.equal(clock.pendingCount(), 1);

  // Simulate stop()/cancel() firing before 150ms rewatch timer runs
  epoch++;
  busy = false;
  guard.cancelRewatch();
  registered.delete("Escape");
  registered.delete("Control+C");
  assert.equal(clock.pendingCount(), 0);

  // Advance well past rewatch delay — Control+C must NEVER come back
  clock.advance(500);
  assert.equal(registered.has("Control+C"), false);
  assert.equal(registered.has("Escape"), false);
});

test("back-to-back synthesized Escape presses still restore Escape once cooldown ends", async () => {
  const clock = createFakeClock();
  const guard = new SelfKeyGuard({
    suppressMs: 300,
    rewatchDelayMs: 150,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  const registered = new Set(["Escape"]);
  const opts = {
    isRegistered: (k) => registered.has(k),
    unregister: (k) => registered.delete(k),
    rewatch: { Escape: () => registered.add("Escape") },
    shouldRewatch: { Escape: () => true },
  };

  await guard.runProtectedPress("escape", async () => {}, opts);
  assert.equal(registered.has("Escape"), false);
  assert.equal(guard.hasPendingRewatch("Escape"), true);

  // Second Escape fires 40ms later while rewatch is still pending
  clock.advance(40);
  await guard.runProtectedPress("escape", async () => {}, opts);
  assert.equal(registered.has("Escape"), false);
  assert.equal(guard.hasPendingRewatch("Escape"), true);

  // 149ms after second press: still waiting
  clock.advance(149);
  assert.equal(registered.has("Escape"), false);

  // 150ms after second press: restored cleanly
  clock.advance(1);
  assert.equal(registered.has("Escape"), true);
});
