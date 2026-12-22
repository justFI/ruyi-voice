const DECISIONS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/decisions";
const DECISION_MODEL = "gemini-decision-2";

const BUSY_SPEECH_CRITERIA = {
  STOP: "The user explicitly asks to stop, pause, cancel, or abort the current action.",
  MERGE:
    "Directly extends or adds details/next step to the currently running desktop task.",
  QUEUE:
    "A new, independent actionable computer command to run after the current task finishes (including commands starting with filler words like 「啊，」「嗯，」「呃，」).",
  CONFLICT:
    "Directly contradicts or replaces the current task, requiring stopping the current task first.",
  IGNORE:
    "Ambient noise, bystander speech, self-talk, pure filler words, or non-command casual chat.",
};
const BUSY_SPEECH_OPTIONS = Object.keys(BUSY_SPEECH_CRITERIA);

const GOAL_STATUS_CRITERIA = {
  DONE: "The user's goal is already clearly completed on the current screen.",
  CONTINUE:
    "The task is ready for the next step or progressing normally toward the goal.",
  STUCK:
    "The screen appears unchanged, blocked, or stuck after the previous action.",
};
const GOAL_STATUS_OPTIONS = Object.keys(GOAL_STATUS_CRITERIA);

const NEXT_ACTION_CRITERIA = {
  UI_CLICK:
    "Click, double-click, right-click, or scroll a visible UI control on screen.",
  KEYBOARD_SHORTCUT:
    "Press a keyboard shortcut or type text into a focused control.",
  APP_ACTION:
    "Open or quit a supported macOS app in the built-in list (NEVER use for mobile apps inside iPhone Mirroring—prefer KEYBOARD_SHORTCUT like primary+1/primary+2/primary+3 or UI_CLICK/drag inside phone screens).",
  WAIT: "Wait briefly for a page, app, or dialog to finish loading.",
  ASK_USER:
    "Ask the user for clarification or confirmation on an ambiguous/irreversible step.",
};
const NEXT_ACTION_OPTIONS = Object.keys(NEXT_ACTION_CRITERIA);

function normalizeCriteria(criteria, options) {
  if (criteria && typeof criteria === "object" && !Array.isArray(criteria)) {
    const entries = Object.entries(criteria).filter(
      ([k, v]) => typeof k === "string" && k && typeof v === "string" && v,
    );
    if (entries.length >= 2) return Object.fromEntries(entries);
  }
  if (Array.isArray(options) && options.length >= 2) {
    return Object.fromEntries(options.map((opt) => [String(opt), String(opt)]));
  }
  return null;
}

function normalizeInput(input) {
  if (typeof input === "string") {
    return [{ type: "text", text: input }];
  }
  return input;
}

/**
 * Evaluates one or more closed-choice questions using Google's Gemini
 * Decisions API (`gemini-decision-2`). Returns `{ ok: true, answers }` or
 * `{ ok: false, error }`.
 */
async function decideQuestions({
  apiKey,
  input,
  questions,
  request = fetch,
  signal,
  timeoutMs = 8000,
} = {}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key || !questions || typeof questions !== "object") {
    return { ok: false, error: "Missing Gemini API key or questions." };
  }

  const signals = [AbortSignal.timeout(timeoutMs)];
  if (signal) signals.push(signal);

  const res = await request(DECISIONS_ENDPOINT, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any(signals),
    headers: {
      "x-goog-api-key": key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: DECISION_MODEL,
      input: normalizeInput(input),
      questions,
    }),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const text = await res.text();
      if (text) {
        try {
          const parsed = JSON.parse(text);
          const msg = parsed?.error?.message || parsed?.message;
          if (msg) detail = `HTTP ${res.status}: ${String(msg).slice(0, 120)}`;
        } catch {
          detail = `HTTP ${res.status}: ${text.slice(0, 120)}`;
        }
      }
    } catch {}
    return { ok: false, error: detail };
  }
  const data = await res.json();
  if (!data?.answers || typeof data.answers !== "object") {
    return { ok: false, error: "Empty answers from Decisions API." };
  }
  return { ok: true, answers: data.answers };
}

/**
 * Evaluates a single closed-choice question using Google's Gemini Decisions API.
 */
async function decideChoice({
  apiKey,
  input,
  instructions,
  criteria,
  options,
  questionId = "decision",
  request = fetch,
  signal,
  timeoutMs = 6000,
} = {}) {
  const criteriaObj = normalizeCriteria(criteria, options);
  if (!criteriaObj) return null;
  const validOptions = Object.keys(criteriaObj);
  const result = await decideQuestions({
    apiKey,
    input,
    questions: {
      [questionId]: {
        type: "choice",
        instructions,
        criteria: criteriaObj,
      },
    },
    request,
    signal,
    timeoutMs,
  });
  if (!result.ok) return null;
  const choice = result.answers?.[questionId]?.choice;
  return validOptions.includes(choice) ? choice : null;
}

/**
 * Classifies spoken follow-up speech during an active desktop task via
 * Gemini Decision 2 (`STOP`, `MERGE`, `QUEUE`, `CONFLICT`, `IGNORE`).
 */
async function classifyBusySpeechWithDecision2({
  apiKey,
  heard,
  goal,
  request = fetch,
  signal,
} = {}) {
  return decideChoice({
    apiKey,
    request,
    signal,
    questionId: "relation",
    criteria: BUSY_SPEECH_CRITERIA,
    input:
      `当前正在执行的桌面任务：「${goal}」\n` +
      `麦克风刚刚听到一句话：「${heard}」`,
    instructions:
      "Classify the relationship between the newly heard speech and the currently running desktop task. If a sentence starts with a filler word like 「啊，」「嗯，」「呃，」 followed by an actionable request, classify it as QUEUE or MERGE, not IGNORE.",
  });
}

function imagePartFromDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUrl);
  if (!match) return null;
  return {
    type: "image",
    mime_type: match[1],
    data: match[2],
    resolution: "low",
  };
}

/**
 * Evaluates current task progress & recommended next action category in the
 * main vision loop using Gemini Decision 2.
 * Returns `{ ok: true, goalStatus, nextAction }` or `{ ok: false, error }`.
 */
async function assessStepProgressWithDecision2({
  apiKey,
  goal,
  lastAction = "",
  frameUrl = "",
  request = fetch,
  signal,
  timeoutMs = 8000,
} = {}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key || !goal) {
    return { ok: false, error: "Missing Gemini API key or goal." };
  }

  const textPart = {
    type: "text",
    text:
      `User goal: ${goal}\n` +
      (lastAction
        ? `Last action executed: ${lastAction}\n`
        : "Initial screen before first action.\n") +
      "Inspect the current screen and evaluate progress.",
  };
  const imgPart = imagePartFromDataUrl(frameUrl);
  const input = imgPart ? [textPart, imgPart] : [textPart];

  const result = await decideQuestions({
    apiKey: key,
    input,
    questions: {
      goal_status: {
        type: "choice",
        instructions:
          "Evaluate whether the user's goal is already completed, progressing, or stuck on the current screen.",
        criteria: GOAL_STATUS_CRITERIA,
      },
      next_action: {
        type: "choice",
        instructions:
          "Select the single best next action category to advance the user's goal.",
        criteria: NEXT_ACTION_CRITERIA,
      },
    },
    request,
    signal,
    timeoutMs,
  });

  if (!result.ok) return { ok: false, error: result.error };
  const goalStatus = GOAL_STATUS_OPTIONS.includes(
    result.answers.goal_status?.choice,
  )
    ? result.answers.goal_status.choice
    : null;
  const nextAction = NEXT_ACTION_OPTIONS.includes(
    result.answers.next_action?.choice,
  )
    ? result.answers.next_action.choice
    : null;
  if (!goalStatus && !nextAction) {
    return { ok: false, error: "Unexpected choice from Decisions API." };
  }
  return { ok: true, goalStatus, nextAction };
}

module.exports = {
  DECISIONS_ENDPOINT,
  DECISION_MODEL,
  BUSY_SPEECH_CRITERIA,
  BUSY_SPEECH_OPTIONS,
  GOAL_STATUS_CRITERIA,
  GOAL_STATUS_OPTIONS,
  NEXT_ACTION_CRITERIA,
  NEXT_ACTION_OPTIONS,
  decideQuestions,
  decideChoice,
  classifyBusySpeechWithDecision2,
  assessStepProgressWithDecision2,
};
