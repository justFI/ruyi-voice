const { tokenize } = require("./extract");
const { isExpired } = require("./consolidate");

function lexicalScore(queryTokens, queryLower, memory) {
  if (!queryTokens.length && !queryLower) return 0;
  const memTokens = Array.isArray(memory.keywords)
    ? memory.keywords
    : tokenize(memory.content + " " + (memory.subject || ""));
  if (!memTokens.length) return 0;

  const memSet = new Set(memTokens);
  let hits = 0;
  for (const t of queryTokens) {
    if (memSet.has(t)) hits++;
  }
  const coverage = queryTokens.length ? hits / queryTokens.length : 0;

  // Substring bonus for exact keyword/entity matches (e.g. project names)
  const contentLower = (memory.content || "").toLowerCase();
  let subHits = 0;
  for (const t of queryTokens) {
    if (t.length >= 2 && contentLower.includes(t)) subHits++;
  }
  const subBonus = queryTokens.length
    ? (subHits / queryTokens.length) * 0.35
    : 0;

  return Math.min(1, coverage * 0.75 + subBonus);
}

/**
 * Retrieves top-K relevant memories for the current query and intent.
 */
function retrieveMemories(
  memories = [],
  query = "",
  { intent = "chat", limit, now = Date.now() } = {},
) {
  const maxItems =
    limit ??
    (intent === "memory_recall" ? 8 : intent === "desktop_task" ? 3 : 5);
  if (!Array.isArray(memories) || !memories.length || maxItems <= 0) return [];

  const queryLower =
    typeof query === "string" ? query.trim().toLowerCase() : "";
  const queryTokens = tokenize(queryLower);

  const scored = [];
  for (const m of memories) {
    if (!m || !m.content || isExpired(m, now)) continue;
    const lex = lexicalScore(queryTokens, queryLower, m);
    const ageDays = Math.max(
      0,
      (now - (m.lastUsedAt || m.createdAt || now)) / 86_400_000,
    );
    const recency = Math.exp(-ageDays / 21);
    const importance = Number.isFinite(m.importance) ? m.importance : 0.6;
    const confidence = Number.isFinite(m.confidence) ? m.confidence : 0.8;

    // Type & semantic cue adjustments
    let typeBoost = 0;
    if (
      /(?:叫什么|名字|称呼|my name)/i.test(queryLower) &&
      m.subject === "user:name"
    ) {
      typeBoost += 0.4;
    }
    if (
      /(?:喜欢|偏好|爱喝|喝什么|吃什么|prefer|like|favorite|drink)/i.test(
        queryLower,
      ) &&
      m.type === "preference"
    ) {
      typeBoost += 0.28;
    }
    if (
      /(?:项目|在做什么|在忙什么|working on|project)/i.test(queryLower) &&
      m.type === "project"
    ) {
      typeBoost += 0.28;
    }
    if (intent === "memory_recall") {
      if (
        m.type === "fact" ||
        m.type === "preference" ||
        m.type === "project"
      ) {
        typeBoost += 0.15;
      }
    } else if (intent === "desktop_task") {
      if (
        m.type === "preference" ||
        m.type === "habit" ||
        m.type === "project"
      ) {
        typeBoost += 0.08;
      } else if (m.type === "episode") {
        typeBoost -= 0.08;
      }
    } else if (m.subject === "user:name" || m.type === "project") {
      typeBoost += 0.08;
    }

    const total =
      lex * 0.55 +
      importance * 0.22 +
      recency * 0.13 +
      confidence * 0.1 +
      typeBoost;

    // Gate threshold so desktop tasks only inject genuinely relevant memories
    const minScore =
      intent === "desktop_task"
        ? 0.42
        : intent === "memory_recall"
          ? 0.18
          : 0.28;
    const requireLex = intent === "desktop_task" ? lex >= 0.15 : false;

    if (total >= minScore && (!requireLex || lex >= 0.15)) {
      scored.push({ memory: m, score: total, lex });
    }
  }

  scored.sort((a, b) => b.score - a.score || b.lex - a.lex);
  return scored.slice(0, maxItems).map((s) => s.memory);
}

/**
 * Retrieves at most 1-2 relevant open follow-ups for conversational turns.
 */
function retrieveFollowups(
  followups = [],
  query = "",
  {
    intent = "chat",
    limit = 1,
    now = Date.now(),
    cooldownMs = 6 * 3600 * 1000,
  } = {},
) {
  if (
    intent === "desktop_task" ||
    !Array.isArray(followups) ||
    !followups.length
  ) {
    return [];
  }
  const queryLower =
    typeof query === "string" ? query.trim().toLowerCase() : "";
  const queryTokens = tokenize(queryLower);
  const isGreetingOrRecall =
    intent === "memory_recall" ||
    /^(?:你好|早安|早上好|晚上好|嗨|哈喽|在吗|回来|hi|hello|hey)/i.test(
      queryLower,
    );

  const candidates = [];
  for (const f of followups) {
    if (!f || f.resolved || isExpired(f, now)) continue;
    if (f.lastMentionedAt && now - f.lastMentionedAt < cooldownMs) continue;
    const lex = lexicalScore(queryTokens, queryLower, f);
    if (lex >= 0.2 || (isGreetingOrRecall && now - f.createdAt >= 60_000)) {
      candidates.push({
        item: f,
        score: lex + (isGreetingOrRecall ? 0.15 : 0),
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, limit).map((c) => c.item);
}

module.exports = {
  lexicalScore,
  retrieveMemories,
  retrieveFollowups,
};
