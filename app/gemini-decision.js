const DECISIONS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/decisions";
const DECISION_MODEL = "gemini-decision-2";
const BUSY_SPEECH_OPTIONS = ["STOP", "MERGE", "QUEUE", "CONFLICT", "IGNORE"];
const GOAL_STATUS_OPTIONS = ["DONE", "CONTINUE", "STUCK"];
const NEXT_ACTION_OPTIONS = [
  "UI_CLICK",
  "KEYBOARD_SHORTCUT",
  "APP_ACTION",
  "WAIT",
  "ASK_USER",
];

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
  timeoutMs = 4000,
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
      input,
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
  options,
  questionId = "decision",
  request = fetch,
  signal,
  timeoutMs = 4000,
} = {}) {
  if (!Array.isArray(options) || options.length < 2) return null;
  const result = await decideQuestions({
    apiKey,
    input,
    questions: {
      [questionId]: {
        type: "choice",
        instructions,
        options,
      },
    },
    request,
    signal,
    timeoutMs,
  });
  if (!result.ok) return null;
  const choice = result.answers?.[questionId]?.choice;
  return options.includes(choice) ? choice : null;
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
    options: BUSY_SPEECH_OPTIONS,
    input:
      `当前正在执行的桌面任务：「${goal}」\n` +
      `麦克风刚刚听到一句话：「${heard}」`,
    instructions:
      "判断这句话与当前桌面任务的关系：\n" +
      "- STOP：明确要求停止、暂停或取消当前动作\n" +
      "- MERGE：与当前任务直接关联，是对当前任务的续说、补充细节或紧接着的下一步操作\n" +
      "- QUEUE：是一条新的、独立的可执行电脑指令，与当前任务无直接关联且不冲突，应排在当前任务后面顺次执行\n" +
      "- CONFLICT：与当前任务直接冲突、否定前一条指令，或要求改做另一件替代任务\n" +
      "- IGNORE：纯环境音、旁人说话、自言自语、纯语气词或非电脑指令的闲聊（注意：如果句子以「啊，」「嗯，」「呃，」等语气词开头但后面是明确的操作/总结/查看指令，应判为 QUEUE 或 MERGE，不要判为 IGNORE）",
  });
}

function imagePartFromDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(dataUrl);
  if (!match) return null;
  return {
    inline_data: {
      mime_type: match[1],
      data: match[2],
    },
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
} = {}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key || !goal) {
    return { ok: false, error: "Missing Gemini API key or goal." };
  }

  const textPart = {
    text:
      `User goal: ${goal}\n` +
      (lastAction
        ? `Last action executed: ${lastAction}\n`
        : "Initial screen before first action.\n") +
      "Inspect the current screen and evaluate progress.",
  };
  const imgPart = imagePartFromDataUrl(frameUrl);
  const input = imgPart ? [textPart, imgPart] : textPart.text;

  const result = await decideQuestions({
    apiKey: key,
    input,
    questions: {
      goal_status: {
        type: "choice",
        instructions:
          "Has the user's goal already been completed on screen (DONE), is it progressing normally or ready for the first step (CONTINUE), or does the last action appear stuck/unchanged (STUCK)?",
        options: GOAL_STATUS_OPTIONS,
      },
      next_action: {
        type: "choice",
        instructions:
          "If steps are needed, which action category is best next: clicking a visible UI element (UI_CLICK), pressing a keyboard shortcut or typing (KEYBOARD_SHORTCUT), opening/quitting an app or built-in script (APP_ACTION), waiting for loading (WAIT), or asking the user (ASK_USER)?",
        options: NEXT_ACTION_OPTIONS,
      },
    },
    request,
    signal,
    timeoutMs: 4000,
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
  BUSY_SPEECH_OPTIONS,
  GOAL_STATUS_OPTIONS,
  NEXT_ACTION_OPTIONS,
  decideQuestions,
  decideChoice,
  classifyBusySpeechWithDecision2,
  assessStepProgressWithDecision2,
};
