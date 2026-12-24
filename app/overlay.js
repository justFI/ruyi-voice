const glowLayer = document.getElementById("glow-layer");
const marksLayer = document.getElementById("marks-layer");
const cursorLayer = document.getElementById("cursor-layer");
const aiCursor = document.getElementById("ai-cursor");
const cursorBubble = document.getElementById("cursor-bubble");
const standaloneBubble = document.getElementById("standalone-bubble");

const GLOW_STATES = new Set([
  "idle",
  "listening",
  "acting",
  "confirming",
  "paused",
]);

const cursorState = { x: 500, y: 500, visible: false };
let cursorBubbleTimer = null;
let standaloneBubbleTimer = null;

function clamp(value, min, max) {
  return Math.max(min, Math.min(value, Math.max(min, max)));
}

function defaultBubbleDuration(text) {
  const len = typeof text === "string" ? text.length : 0;
  return Math.min(12000, Math.max(2600, len * 85));
}

function positionBubble(el, px, py, offsetX, offsetY, centeredTop = false) {
  const margin = 10;
  const wasVisible = el.classList.contains("visible");
  const prevLeft = el.style.left;
  const prevTop = el.style.top;
  const prevTransition = el.style.transition;

  // Measure unconstrained multi-line dimensions after textContent is updated
  el.style.transition = "none";
  el.style.left = "0px";
  el.style.top = "0px";
  const w = el.offsetWidth;
  const h = el.offsetHeight;

  let left;
  let top;

  if (centeredTop) {
    left = clamp((innerWidth - w) / 2, margin, innerWidth - w - margin);
    top = clamp(24, margin, innerHeight - h - margin);
  } else {
    left = px + offsetX + w <= innerWidth - margin ? px + offsetX : px - w - 12;
    top = py + offsetY + h <= innerHeight - margin ? py + offsetY : py - h - 12;
    left = clamp(left, margin, innerWidth - w - margin);
    top = clamp(top, margin, innerHeight - h - margin);
  }

  if (wasVisible) {
    el.style.left = prevLeft;
    el.style.top = prevTop;
    void el.offsetWidth;
    el.style.transition = prevTransition;
    el.style.left = left + "px";
    el.style.top = top + "px";
  } else {
    el.style.left = left + "px";
    el.style.top = top + "px";
    void el.offsetWidth;
    el.style.transition = prevTransition;
  }
}

function hideCursorBubble() {
  clearTimeout(cursorBubbleTimer);
  cursorBubbleTimer = null;
  cursorBubble.classList.remove("visible");
}

function showCursorBubble(text, x, y, tone) {
  clearTimeout(cursorBubbleTimer);
  cursorBubble.textContent = text;
  if (tone) cursorBubble.dataset.tone = tone;
  else delete cursorBubble.dataset.tone;

  const px = (x * innerWidth) / 1000;
  const py = (y * innerHeight) / 1000;
  positionBubble(cursorBubble, px, py, 24, 34, false);
  cursorBubble.classList.add("visible");

  cursorBubbleTimer = setTimeout(() => {
    cursorBubble.classList.remove("visible");
    cursorBubbleTimer = null;
  }, defaultBubbleDuration(text));
}

function hideStandaloneBubble() {
  clearTimeout(standaloneBubbleTimer);
  standaloneBubbleTimer = null;
  standaloneBubble.classList.remove("visible");
}

function triggerCursorPulse(x, y) {
  const ring = document.createElement("div");
  ring.className = "cursor-pulse";
  ring.style.left = x / 10 + "vw";
  ring.style.top = y / 10 + "vh";
  cursorLayer.append(ring);
  setTimeout(() => ring.remove(), 460);
}

// Layer 1: Full-screen ambient state glow
sky.on("glow", (state) => {
  glowLayer.dataset.state = GLOW_STATES.has(state) ? state : "idle";
});

// Layer 2: Persistent AI virtual cursor & contextual bubbles
sky.on("cursor", (payload) => {
  if (!payload || payload.hidden) {
    cursorState.visible = false;
    aiCursor.classList.remove("visible");
    hideCursorBubble();
    return;
  }

  const x = typeof payload.x === "number" ? payload.x : cursorState.x;
  const y = typeof payload.y === "number" ? payload.y : cursorState.y;
  const wasVisible = cursorState.visible;

  cursorState.x = x;
  cursorState.y = y;
  cursorState.visible = true;

  if (payload.state) aiCursor.dataset.state = payload.state;
  else delete aiCursor.dataset.state;

  if (!wasVisible) {
    aiCursor.classList.add("instant");
    aiCursor.style.left = x / 10 + "vw";
    aiCursor.style.top = y / 10 + "vh";
    void aiCursor.offsetWidth;
    aiCursor.classList.remove("instant");
  } else {
    aiCursor.style.left = x / 10 + "vw";
    aiCursor.style.top = y / 10 + "vh";
  }

  aiCursor.classList.add("visible");

  if (payload.pulse) triggerCursorPulse(x, y);

  if (typeof payload.label === "string") {
    if (payload.label) {
      showCursorBubble(payload.label, x, y, payload.state);
    } else {
      hideCursorBubble();
    }
  } else if (cursorBubble.classList.contains("visible")) {
    const px = (x * innerWidth) / 1000;
    const py = (y * innerHeight) / 1000;
    positionBubble(cursorBubble, px, py, 24, 34, false);
  }
});

sky.on("bubble", (payload) => {
  if (!payload || !payload.text) {
    hideStandaloneBubble();
    return;
  }

  clearTimeout(standaloneBubbleTimer);
  standaloneBubble.textContent = payload.text;
  if (payload.tone) standaloneBubble.dataset.tone = payload.tone;
  else delete standaloneBubble.dataset.tone;

  const hasCoords =
    typeof payload.x === "number" && typeof payload.y === "number";

  if (hasCoords) {
    const px = (payload.x * innerWidth) / 1000;
    const py = (payload.y * innerHeight) / 1000;
    positionBubble(standaloneBubble, px, py, 16, 22, false);
  } else if (cursorState.visible) {
    hideCursorBubble();
    const px = (cursorState.x * innerWidth) / 1000;
    const py = (cursorState.y * innerHeight) / 1000;
    positionBubble(standaloneBubble, px, py, 24, 34, false);
  } else {
    positionBubble(standaloneBubble, 0, 0, 0, 0, true);
  }

  standaloneBubble.classList.add("visible");

  const duration =
    typeof payload.duration === "number"
      ? payload.duration
      : defaultBubbleDuration(payload.text);
  if (duration > 0) {
    standaloneBubbleTimer = setTimeout(() => {
      standaloneBubble.classList.remove("visible");
      standaloneBubbleTimer = null;
    }, duration);
  } else {
    standaloneBubbleTimer = null;
  }
});

// Layer 3: Transient marks (clear ONLY clears #marks-layer)
sky.on("clear", () => marksLayer.replaceChildren());
sky.on("mark", (s) => {
  const el = document.createElement("div");
  el.className = s.action;
  if (s.action === "ripple") {
    el.style.left = s.x / 10 + "vw";
    el.style.top = s.y / 10 + "vh";
    marksLayer.append(el);
    setTimeout(() => el.remove(), 460);
    return;
  }
  Object.assign(el.style, {
    left: s.x / 10 + "vw",
    top: s.y / 10 + "vh",
    width: (s.w || 0) / 10 + "vw",
    height: (s.h || 0) / 10 + "vh",
  });
  if (s.action === "line") {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    line.setAttribute("width", "100%");
    line.setAttribute("height", "100%");
    line.innerHTML =
      '<line x2="100%" y2="100%" stroke="#267bff" stroke-width="5"/>';
    el.append(line);
  }
  marksLayer.append(el);
  if (s.action === "label") return placeLabel(el, s);
  if (s.text) {
    const label = document.createElement("span");
    label.dir = "auto";
    label.textContent = s.text;
    el.append(label);
    const b = label.getBoundingClientRect();
    label.style.left = Math.min(0, innerWidth - b.right - 8) + "px";
    label.style.top =
      (b.top < 0 ? 8 - b.top : Math.min(0, innerHeight - b.bottom - 8)) + "px";
  }
});
