const DECISIONS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/decisions";
const DECISION_MODEL = "gemini-decision-2";
const BUSY_SPEECH_OPTIONS = ["STOP", "MERGE", "QUEUE", "CONFLICT", "IGNORE"];

/**
 * Evaluates a closed-choice question using Google's Gemini Decisions API
 * (`gemini-decision-2`). Returns the top choice string or null if unavailable.
 */
async function decideChoice({
  apiKey,
  input,
  instructions,
  options,
  questionId = "decision",
  request = fetch,
  signal,
  timeoutMs = 3000,
} = {}) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!key || !Array.isArray(options) || options.length < 2) return null;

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
      questions: {
        [questionId]: {
          type: "choice",
          instructions,
          options,
        },
      },
    }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  const choice = data?.answers?.[questionId]?.choice;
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

module.exports = {
  DECISIONS_ENDPOINT,
  DECISION_MODEL,
  BUSY_SPEECH_OPTIONS,
  decideChoice,
  classifyBusySpeechWithDecision2,
};
