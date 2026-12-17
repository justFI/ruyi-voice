const OWN_APP_PATTERN = /^(?:ruyi|opensky|electron)$/i;

function isOwnApp(name) {
  return typeof name === "string" && OWN_APP_PATTERN.test(name.trim());
}

/**
 * Returns displays in a stable order: primary first as Display 1, then
 * secondary displays sorted left-to-right (x) and top-to-bottom (y).
 */
function sortDisplays(displays = [], primaryDisplay = null) {
  if (!Array.isArray(displays) || !displays.length) {
    return primaryDisplay ? [primaryDisplay] : [];
  }
  const primaryId =
    primaryDisplay?.id != null ? String(primaryDisplay.id) : null;
  const copy = [...displays];
  copy.sort((a, b) => {
    const aPrimary = primaryId != null && String(a.id) === primaryId;
    const bPrimary = primaryId != null && String(b.id) === primaryId;
    if (aPrimary !== bPrimary) return aPrimary ? -1 : 1;
    const ax = a.bounds?.x ?? 0;
    const bx = b.bounds?.x ?? 0;
    if (ax !== bx) return ax - bx;
    return (a.bounds?.y ?? 0) - (b.bounds?.y ?? 0);
  });
  return copy;
}

function pointInBounds(point, bounds) {
  if (!point || !bounds) return false;
  return (
    point.x >= bounds.x &&
    point.x < bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y < bounds.y + bounds.height
  );
}

function distanceToBounds(point, bounds) {
  const dx =
    point.x < bounds.x
      ? bounds.x - point.x
      : point.x > bounds.x + bounds.width
        ? point.x - (bounds.x + bounds.width)
        : 0;
  const dy =
    point.y < bounds.y
      ? bounds.y - point.y
      : point.y > bounds.y + bounds.height
        ? point.y - (bounds.y + bounds.height)
        : 0;
  return Math.hypot(dx, dy);
}

/**
 * Finds the display containing `point` (handles negative multi-monitor coordinates),
 * falling back to the nearest display if the point sits on an edge/gap.
 */
function displayContainingPoint(displays = [], point, fallback = null) {
  if (!Array.isArray(displays) || !displays.length) return fallback;
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
    return fallback || displays[0];
  }
  const exact = displays.find((d) => pointInBounds(point, d.bounds));
  if (exact) return exact;
  let nearest = displays[0];
  let best = Infinity;
  for (const d of displays) {
    if (!d?.bounds) continue;
    const dist = distanceToBounds(point, d.bounds);
    if (dist < best) {
      best = dist;
      nearest = d;
    }
  }
  return nearest || fallback || displays[0];
}

function windowCenter(bounds) {
  if (
    !bounds ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height) ||
    bounds.width < 40 ||
    bounds.height < 40
  ) {
    return null;
  }
  return {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2,
  };
}

function ownerMatches(windowOwner, appName) {
  if (!windowOwner || !appName) return false;
  const a = windowOwner.trim().toLowerCase();
  const b = appName.trim().toLowerCase();
  return a === b || a.includes(b) || b.includes(a);
}

/**
 * Finds the display holding the frontmost visible window of the active non-Ruyi app.
 */
function findFrontmostWindowDisplay(
  displays = [],
  windows = [],
  { frontAppName = "", frontAppPid = 0 } = {},
) {
  if (!Array.isArray(displays) || !displays.length) return null;
  if (!Array.isArray(windows) || !windows.length) return null;

  const valid = windows.filter(
    (w) => w && !isOwnApp(w.owner) && windowCenter(w.bounds) !== null,
  );
  if (!valid.length) return null;

  let hit = null;
  if (Number.isFinite(frontAppPid) && frontAppPid > 0) {
    hit = valid.find((w) => w.pid === frontAppPid) || null;
  }
  if (!hit && frontAppName && !isOwnApp(frontAppName)) {
    hit = valid.find((w) => ownerMatches(w.owner, frontAppName)) || null;
  }
  // On platforms where only the single foreground window rect is returned without
  // an owner name (e.g. Windows GetForegroundWindow), use that window directly.
  if (!hit && !frontAppName && (!frontAppPid || frontAppPid <= 0)) {
    hit = valid[0];
  }
  if (!hit) return null;
  return displayContainingPoint(displays, windowCenter(hit.bounds), null);
}

/**
 * Parses and validates a switch_display target string.
 * Supports: "1", "2", "display 2", "primary"/"main"/"主屏", "secondary"/"副屏",
 * "next"/"other"/"下一个", "prev"/"previous"/"上一个", "left"/"right"/"up"/"down"
 * (and Chinese directions 左/右/上/下).
 */
function parseDisplayTarget(raw) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const clean = raw.trim().toLowerCase();

  const numMatch =
    /^(?:display\s*|screen\s*|monitor\s*|第?\s*|屏幕\s*|显示器\s*)?(\d+)(?:\s*(?:号|屏))?$/.exec(
      clean,
    );
  if (numMatch) {
    const index = Number(numMatch[1]);
    if (Number.isInteger(index) && index >= 1 && index <= 16) {
      return { kind: "index", index };
    }
    return null;
  }

  if (/^(?:primary|main|主屏|主显示器)$/.test(clean)) {
    return { kind: "primary" };
  }
  if (/^(?:secondary|external|副屏|外接屏|副显示器)$/.test(clean)) {
    return { kind: "secondary" };
  }
  if (
    /^(?:next|other|another|下一个|下一屏|另一个|另一屏|切屏|换屏)$/.test(clean)
  ) {
    return { kind: "next" };
  }
  if (/^(?:prev|previous|上一个|上一屏)$/.test(clean)) {
    return { kind: "prev" };
  }
  if (/^(?:left|左|左屏|左侧|左边)$/.test(clean)) {
    return { kind: "direction", dir: "left" };
  }
  if (/^(?:right|右|右屏|右侧|右边)$/.test(clean)) {
    return { kind: "direction", dir: "right" };
  }
  if (/^(?:up|top|上|上屏|上方)$/.test(clean)) {
    return { kind: "direction", dir: "up" };
  }
  if (/^(?:down|bottom|下|下屏|下方)$/.test(clean)) {
    return { kind: "direction", dir: "down" };
  }
  return null;
}

function resolveDisplayByTarget(
  targetRaw,
  displays = [],
  primaryDisplay = null,
  currentDisplayId = null,
) {
  const ordered = sortDisplays(displays, primaryDisplay);
  if (!ordered.length) return null;
  const parsed = parseDisplayTarget(targetRaw);
  if (!parsed) return null;

  const currentIdx = Math.max(
    0,
    ordered.findIndex((d) => String(d.id) === String(currentDisplayId)),
  );
  const current = ordered[currentIdx] || ordered[0];

  if (parsed.kind === "index") {
    return ordered[parsed.index - 1] || null;
  }
  if (parsed.kind === "primary") {
    return ordered[0];
  }
  if (parsed.kind === "secondary") {
    return ordered[1] || ordered[0];
  }
  if (parsed.kind === "next") {
    return ordered[(currentIdx + 1) % ordered.length];
  }
  if (parsed.kind === "prev") {
    return ordered[(currentIdx - 1 + ordered.length) % ordered.length];
  }
  if (parsed.kind === "direction") {
    const cx = current.bounds.x + current.bounds.width / 2;
    const cy = current.bounds.y + current.bounds.height / 2;
    const candidates = ordered.filter((d) => {
      if (String(d.id) === String(current.id)) return false;
      const dx = d.bounds.x + d.bounds.width / 2 - cx;
      const dy = d.bounds.y + d.bounds.height / 2 - cy;
      if (parsed.dir === "left") return dx < -10;
      if (parsed.dir === "right") return dx > 10;
      if (parsed.dir === "up") return dy < -10;
      if (parsed.dir === "down") return dy > 10;
      return false;
    });
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const da = Math.hypot(
        a.bounds.x + a.bounds.width / 2 - cx,
        a.bounds.y + a.bounds.height / 2 - cy,
      );
      const db = Math.hypot(
        b.bounds.x + b.bounds.width / 2 - cx,
        b.bounds.y + b.bounds.height / 2 - cy,
      );
      return da - db;
    });
    return candidates[0];
  }
  return null;
}

/**
 * Matches a desktopCapturer screen source by desired display_id,
 * falling back to primary display or single available source.
 */
function matchCaptureSource(
  sources = [],
  desiredDisplayId = null,
  primaryDisplayId = null,
) {
  if (!Array.isArray(sources) || !sources.length) return null;
  if (desiredDisplayId != null) {
    const exact = sources.find(
      (s) => String(s.display_id) === String(desiredDisplayId),
    );
    if (exact) return exact;
  }
  if (primaryDisplayId != null) {
    const primaryHit = sources.find(
      (s) => String(s.display_id) === String(primaryDisplayId),
    );
    if (primaryHit) return primaryHit;
  }
  return sources.length === 1 ? sources[0] : sources[0];
}

/**
 * Formats a concise multi-display summary (empty string for single display)
 * showing each monitor's index, geometry, active capture flag, and visible apps.
 */
function formatDisplaysSummary({
  displays = [],
  primaryDisplay = null,
  activeDisplayId = null,
  windows = [],
} = {}) {
  const ordered = sortDisplays(displays, primaryDisplay);
  if (ordered.length <= 1) return "";

  const primaryId =
    primaryDisplay?.id != null
      ? String(primaryDisplay.id)
      : String(ordered[0].id);
  const activeId =
    activeDisplayId != null ? String(activeDisplayId) : primaryId;

  const appsByDisplay = new Map(ordered.map((d) => [String(d.id), []]));
  for (const w of windows || []) {
    if (!w || !w.owner || isOwnApp(w.owner)) continue;
    const center = windowCenter(w.bounds);
    if (!center) continue;
    const disp = displayContainingPoint(ordered, center, null);
    if (!disp) continue;
    const list = appsByDisplay.get(String(disp.id));
    if (list && !list.includes(w.owner) && list.length < 4) {
      list.push(w.owner);
    }
  }

  let activeIndex = 1;
  const lines = ordered.map((d, i) => {
    const idx = i + 1;
    const idStr = String(d.id);
    const isPrimary = idStr === primaryId;
    const isActive = idStr === activeId;
    if (isActive) activeIndex = idx;
    const b = d.bounds || { x: 0, y: 0, width: 0, height: 0 };
    const tags = [];
    if (isPrimary) tags.push("primary");
    if (isActive) tags.push("ACTIVE");
    const tagText = tags.length ? ` (${tags.join(", ")})` : "";
    const apps = appsByDisplay.get(idStr) || [];
    const appText = apps.length ? ` — visible apps: ${apps.join(", ")}` : "";
    return `- Display ${idx}${tagText}: ${b.width}x${b.height} at (${b.x},${b.y})${appText}`;
  });

  return [
    `Multi-display layout (this screenshot is Display ${activeIndex}):`,
    ...lines,
    'To inspect or act on another display, call switch_display with text like "1", "2", "next", "primary", "left", or "right".',
  ].join("\n");
}

/**
 * Manages auto-follow vs explicit switch_display locking across frames.
 * - Explicit switch_display locks onto the chosen display so auto-follow does
 *   not immediately bounce back on the next turn.
 * - Switching to a genuinely different foreground app releases the lock so
 *   operations like open("chrome") automatically follow the newly active app.
 */
class DisplayTracker {
  constructor() {
    this.lockedDisplayId = null;
    this.lockedFrontApp = "";
  }

  reset() {
    this.lockedDisplayId = null;
    this.lockedFrontApp = "";
  }

  switchTo(
    targetRaw,
    {
      displays = [],
      primaryDisplay = null,
      currentDisplayId = null,
      frontAppName = "",
    } = {},
  ) {
    const ordered = sortDisplays(displays, primaryDisplay);
    const target = resolveDisplayByTarget(
      targetRaw,
      ordered,
      primaryDisplay,
      currentDisplayId,
    );
    if (!target) {
      throw Error(
        `Cannot switch display to "${targetRaw}". Available displays: 1–${ordered.length} (or primary, secondary, next, left, right).`,
      );
    }
    this.lockedDisplayId = String(target.id);
    this.lockedFrontApp =
      frontAppName && !isOwnApp(frontAppName)
        ? frontAppName.trim().toLowerCase()
        : "";
    const index =
      ordered.findIndex((d) => String(d.id) === String(target.id)) + 1;
    return { display: target, index, total: ordered.length };
  }

  resolveTargetDisplay({
    displays = [],
    primaryDisplay = null,
    windows = [],
    frontAppName = "",
    frontAppPid = 0,
    cursorPoint = null,
  } = {}) {
    const ordered = sortDisplays(displays, primaryDisplay);
    const fallback = primaryDisplay || ordered[0] || null;
    if (ordered.length <= 1) {
      this.reset();
      return { display: fallback, reason: "single_display" };
    }

    const normalizedFront =
      frontAppName && !isOwnApp(frontAppName)
        ? frontAppName.trim().toLowerCase()
        : "";

    if (this.lockedDisplayId != null) {
      const locked = ordered.find(
        (d) => String(d.id) === String(this.lockedDisplayId),
      );
      if (!locked) {
        this.reset();
      } else if (
        !normalizedFront ||
        !this.lockedFrontApp ||
        normalizedFront === this.lockedFrontApp
      ) {
        if (!this.lockedFrontApp && normalizedFront) {
          this.lockedFrontApp = normalizedFront;
        }
        return { display: locked, reason: "locked" };
      } else {
        // Active app changed to a different application: release manual lock and follow it.
        this.reset();
      }
    }

    const fromWindow = findFrontmostWindowDisplay(ordered, windows, {
      frontAppName,
      frontAppPid,
    });
    if (fromWindow) {
      return { display: fromWindow, reason: "front_window" };
    }

    if (
      cursorPoint &&
      Number.isFinite(cursorPoint.x) &&
      Number.isFinite(cursorPoint.y)
    ) {
      return {
        display: displayContainingPoint(ordered, cursorPoint, fallback),
        reason: "cursor",
      };
    }

    return { display: fallback, reason: "primary" };
  }
}

module.exports = {
  isOwnApp,
  sortDisplays,
  displayContainingPoint,
  findFrontmostWindowDisplay,
  parseDisplayTarget,
  resolveDisplayByTarget,
  matchCaptureSource,
  formatDisplaysSummary,
  DisplayTracker,
};
