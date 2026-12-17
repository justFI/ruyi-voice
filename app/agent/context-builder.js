const {
  SAFETY_RULES,
  CHAT_STYLE_GUIDE,
  TASK_STYLE_GUIDE,
  desktopOperationGuide,
  loadPersonality,
} = require("./personality");

function formatMemoriesBlock(memories = [], intent = "chat") {
  if (!Array.isArray(memories) || !memories.length) return "";
  const lines = memories.map((m) => `- [${m.type}] ${m.content}`);
  const header =
    intent === "desktop_task"
      ? "与当前任务可能相关的用户偏好/记忆："
      : "你记得的与当前话题相关的用户记忆（自然使用，不要生硬复述标签）：";
  return `${header}\n${lines.join("\n")}`;
}

function formatFollowupsBlock(followups = []) {
  if (!Array.isArray(followups) || !followups.length) return "";
  const lines = followups.map((f) => `- ${f.content}`);
  return (
    "此前聊到过但当时未完待续的话题（仅在和当前语境自然衔接时顺口提起一句，不要生硬催促）：\n" +
    lines.join("\n")
  );
}

function formatSummaryBlock(summary = "") {
  const clean = typeof summary === "string" ? summary.trim() : "";
  if (!clean) return "";
  return `更早对话摘要：\n${clean}`;
}

/**
 * Assembles the system prompt and context sections tailored to the detected intent.
 */
function buildContext({
  intent = "chat",
  personality,
  personalityPath,
  dataDir,
  profileText = "",
  memories = [],
  followups = [],
  emotionHint = "",
  summary = "",
  recentHistory = [],
  currentGoal = "",
  userPreferences = "",
  languageInstructions = "",
  extraDesktopInstructions = "",
  platform = process.platform,
} = {}) {
  const identity = loadPersonality({ personality, personalityPath, dataDir });
  const isTask = intent === "desktop_task";
  const sections = [identity, SAFETY_RULES];

  if (isTask) {
    sections.push(TASK_STYLE_GUIDE);
    sections.push(desktopOperationGuide(platform));
    if (extraDesktopInstructions && extraDesktopInstructions.trim()) {
      sections.push(extraDesktopInstructions.trim());
    }
  } else {
    sections.push(CHAT_STYLE_GUIDE);
  }

  if (profileText && profileText.trim()) {
    sections.push(profileText.trim());
  }

  const memBlock = formatMemoriesBlock(memories, intent);
  if (memBlock) sections.push(memBlock);

  if (!isTask) {
    const followupBlock = formatFollowupsBlock(followups);
    if (followupBlock) sections.push(followupBlock);
    if (emotionHint && emotionHint.trim()) {
      sections.push(emotionHint.trim());
    }
  }

  const summaryBlock = formatSummaryBlock(summary);
  if (summaryBlock) sections.push(summaryBlock);

  if (isTask && currentGoal && currentGoal.trim()) {
    sections.push(`当前任务目标：${currentGoal.trim()}`);
  }

  const prefParts = [languageInstructions, userPreferences]
    .map((s) => (typeof s === "string" ? s.trim() : ""))
    .filter(Boolean);
  if (prefParts.length) {
    sections.push("用户偏好与语言设置：\n" + prefParts.join("\n"));
  }

  const systemPrompt = sections.join("\n\n");
  const historyMessages = Array.isArray(recentHistory)
    ? recentHistory
        .filter(
          (m) =>
            m &&
            (m.role === "user" || m.role === "assistant") &&
            typeof m.content === "string" &&
            m.content.trim().length > 0,
        )
        .map((m) => ({ role: m.role, content: m.content }))
    : [];

  return {
    intent,
    needsScreen: isTask,
    needsTools: isTask,
    systemPrompt,
    historyMessages,
  };
}

module.exports = {
  buildContext,
  formatMemoriesBlock,
  formatFollowupsBlock,
  formatSummaryBlock,
};
