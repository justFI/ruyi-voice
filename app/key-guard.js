const DEFAULT_SUPPRESS_MS = 300;
const DEFAULT_REWATCH_DELAY_MS = 150;

/**
 * Returns the global stop shortcut name(s) that a synthesized key chord could trigger.
 */
function matchedStopShortcuts(rawChord, platform = process.platform) {
  if (typeof rawChord !== "string") return [];
  const parts = rawChord
    .trim()
    .toLowerCase()
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      if (p === "esc") return "escape";
      if (p === "control") return "ctrl";
      if (p === "primary") return platform === "darwin" ? "cmd" : "ctrl";
      return p;
    });
  if (!parts.length) return [];

  const matched = [];
  if (parts.length === 1 && parts[0] === "escape") {
    matched.push("Escape");
  }
  if (parts.length === 2 && parts.includes("ctrl") && parts.includes("c")) {
    matched.push("Control+C");
  }
  return matched;
}

/**
 * Guards global stop shortcuts (Escape / Control+C) against being triggered by
 * Ruyi's own synthesized key presses:
 * 1. Suppresses callbacks for a short time window around synthesized presses.
 * 2. Delays re-registering global shortcuts until the OS event queue drains.
 * 3. Cancels pending re-registration timers on cancel/stop/finish to avoid races.
 */
class SelfKeyGuard {
  constructor({
    suppressMs = DEFAULT_SUPPRESS_MS,
    rewatchDelayMs = DEFAULT_REWATCH_DELAY_MS,
    now = () => Date.now(),
    setTimer = (fn, ms) => {
      const id = setTimeout(fn, ms);
      id.unref?.();
      return id;
    },
    clearTimer = (id) => clearTimeout(id),
  } = {}) {
    this.suppressMs = suppressMs;
    this.rewatchDelayMs = rewatchDelayMs;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.suppressedUntil = new Map();
    this.rewatchTimers = new Map();
  }

  markSelfKey(shortcut, durationMs = this.suppressMs) {
    if (!shortcut) return;
    const until = this.now() + Math.max(0, durationMs);
    const existing = this.suppressedUntil.get(shortcut) || 0;
    if (until > existing) this.suppressedUntil.set(shortcut, until);
  }

  shouldIgnore(shortcut) {
    const until = this.suppressedUntil.get(shortcut);
    if (!until) return false;
    if (this.now() < until) return true;
    this.suppressedUntil.delete(shortcut);
    return false;
  }

  hasPendingRewatch(shortcut) {
    return this.rewatchTimers.has(shortcut);
  }

  cancelRewatch(shortcut) {
    if (shortcut) {
      const id = this.rewatchTimers.get(shortcut);
      if (id != null) {
        this.clearTimer(id);
        this.rewatchTimers.delete(shortcut);
      }
      return;
    }
    for (const id of this.rewatchTimers.values()) {
      this.clearTimer(id);
    }
    this.rewatchTimers.clear();
  }

  scheduleRewatch(
    shortcut,
    registerFn,
    { shouldRewatch = () => true, delayMs = this.rewatchDelayMs } = {},
  ) {
    if (!shortcut || typeof registerFn !== "function") return;
    this.cancelRewatch(shortcut);
    const timer = this.setTimer(
      () => {
        this.rewatchTimers.delete(shortcut);
        if (shouldRewatch()) registerFn();
      },
      Math.max(0, delayMs),
    );
    this.rewatchTimers.set(shortcut, timer);
  }

  /**
   * Wraps a synthesized key press so matching global stop shortcuts are
   * unregistered before sending, suppressed across the OS event window, and
   * only re-registered after a short delay if still active.
   */
  async runProtectedPress(
    chord,
    pressFn,
    {
      platform = process.platform,
      isRegistered = () => false,
      unregister = () => {},
      rewatch = {},
      shouldRewatch = {},
    } = {},
  ) {
    const shortcuts = matchedStopShortcuts(chord, platform);
    const toRestore = [];

    for (const key of shortcuts) {
      const hadPendingRewatch = this.hasPendingRewatch(key);
      this.cancelRewatch(key);
      this.markSelfKey(key);
      if (isRegistered(key)) {
        unregister(key);
        toRestore.push(key);
      } else if (hadPendingRewatch) {
        toRestore.push(key);
      }
    }

    try {
      return await pressFn();
    } finally {
      for (const key of shortcuts) {
        this.markSelfKey(key);
      }
      for (const key of toRestore) {
        const registerFn = rewatch[key];
        const checkFn = shouldRewatch[key] || (() => true);
        if (typeof registerFn === "function" && checkFn()) {
          this.scheduleRewatch(key, registerFn, { shouldRewatch: checkFn });
        }
      }
    }
  }
}

module.exports = {
  DEFAULT_SUPPRESS_MS,
  DEFAULT_REWATCH_DELAY_MS,
  matchedStopShortcuts,
  SelfKeyGuard,
};
