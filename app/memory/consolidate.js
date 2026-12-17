const { tokenize } = require("./extract");

const EXCLUSIVE_SUBJECTS = new Set([
  "user:name",
  "user:location",
  "user:role",
  "pref:drink",
  "pref:editor",
]);

function jaccard(a = [], b = []) {
  if (!a.length || !b.length) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let overlap = 0;
  for (const item of setA) {
    if (setB.has(item)) overlap++;
  }
  const union = setA.size + setB.size - overlap;
  return union === 0 ? 0 : overlap / union;
}

function isExpired(item, now = Date.now()) {
  return typeof item?.expiresAt === "number" && item.expiresAt <= now;
}

/**
 * Merges incoming memories into existing list with deduplication,
 * conflict/correction updates, expiration pruning, and capacity bounds.
 */
function consolidateMemories(
  existing = [],
  incoming = [],
  { now = Date.now(), maxMemories = 500 } = {},
) {
  // Drop expired entries first
  const list = existing
    .filter((m) => m && typeof m.content === "string" && !isExpired(m, now))
    .map((m) => ({
      ...m,
      keywords: Array.isArray(m.keywords) ? m.keywords : tokenize(m.content),
    }));

  for (const raw of incoming) {
    if (!raw || !raw.content || isExpired(raw, now)) continue;
    const candidate = {
      ...raw,
      keywords:
        Array.isArray(raw.keywords) && raw.keywords.length
          ? raw.keywords
          : tokenize(raw.content + " " + (raw.subject || "")),
    };

    let matchedIdx = -1;
    let bestSim = 0;

    for (let i = 0; i < list.length; i++) {
      const cur = list[i];
      // Exact subject match for exclusive subjects or same type + subject
      if (
        cur.subject &&
        candidate.subject &&
        cur.subject === candidate.subject &&
        (EXCLUSIVE_SUBJECTS.has(candidate.subject) ||
          cur.type === candidate.type)
      ) {
        matchedIdx = i;
        bestSim = 1;
        break;
      }

      // Same polarity conflict on preference (e.g. "喜欢美式咖啡" vs "不喜欢美式咖啡")
      if (cur.type === "preference" && candidate.type === "preference") {
        const sim = jaccard(cur.keywords, candidate.keywords);
        if (
          sim >= 0.45 &&
          (candidate.isCorrection || cur.polarity !== candidate.polarity)
        ) {
          if (sim > bestSim) {
            bestSim = sim;
            matchedIdx = i;
          }
          continue;
        }
      }

      // General near-duplicate detection
      if (cur.type === candidate.type) {
        const sim = jaccard(cur.keywords, candidate.keywords);
        if (sim >= 0.65 && sim > bestSim) {
          bestSim = sim;
          matchedIdx = i;
        }
      }
    }

    if (matchedIdx >= 0) {
      const prev = list[matchedIdx];
      const shouldReplaceContent =
        candidate.isCorrection ||
        EXCLUSIVE_SUBJECTS.has(candidate.subject) ||
        prev.polarity !== candidate.polarity ||
        candidate.confidence >= prev.confidence ||
        candidate.content.length >= prev.content.length;

      list[matchedIdx] = {
        ...prev,
        subject: candidate.subject || prev.subject,
        content: shouldReplaceContent ? candidate.content : prev.content,
        polarity: candidate.polarity || prev.polarity,
        importance: Math.max(
          prev.importance || 0.5,
          candidate.importance || 0.5,
        ),
        confidence: candidate.isCorrection
          ? candidate.confidence
          : Math.max(prev.confidence || 0.7, candidate.confidence || 0.7),
        source:
          candidate.source === "explicit_remember"
            ? "explicit_remember"
            : candidate.source || prev.source,
        lastUsedAt: now,
        expiresAt:
          candidate.expiresAt === null
            ? null
            : Math.max(prev.expiresAt || 0, candidate.expiresAt || 0) || null,
        keywords: shouldReplaceContent
          ? candidate.keywords
          : [...new Set([...prev.keywords, ...candidate.keywords])],
      };
    } else {
      list.push({
        id: candidate.id,
        type: candidate.type,
        subject: candidate.subject,
        content: candidate.content,
        importance: candidate.importance ?? 0.65,
        confidence: candidate.confidence ?? 0.85,
        source: candidate.source || "user_stated",
        createdAt: candidate.createdAt || now,
        lastUsedAt: candidate.lastUsedAt || now,
        expiresAt: candidate.expiresAt ?? null,
        polarity: candidate.polarity || "positive",
        keywords: candidate.keywords,
      });
    }
  }

  // Enforce maxMemories by keeping highest-value entries
  if (list.length > maxMemories) {
    list.sort((a, b) => {
      const score = (m) => {
        const ageDays = Math.max(
          0,
          (now - (m.lastUsedAt || m.createdAt || now)) / 86_400_000,
        );
        const recency = Math.exp(-ageDays / 30);
        return (m.importance || 0.5) * 0.65 + recency * 0.35;
      };
      return score(b) - score(a);
    });
    list.length = maxMemories;
  }

  return list;
}

/**
 * Merges incoming follow-ups, resolves completed ones, and drops expired items.
 */
function consolidateFollowups(
  existing = [],
  incoming = [],
  resolvedQueries = [],
  { now = Date.now(), maxFollowups = 20 } = {},
) {
  let list = existing.filter((f) => f && !f.resolved && !isExpired(f, now));

  if (resolvedQueries.length) {
    const queryTokens = resolvedQueries.flatMap((q) => tokenize(q));
    list = list.filter((f) => {
      const overlap = jaccard(f.keywords || tokenize(f.content), queryTokens);
      return overlap < 0.25;
    });
  }

  for (const item of incoming) {
    if (!item || !item.content || isExpired(item, now)) continue;
    const kw = item.keywords?.length ? item.keywords : tokenize(item.content);
    const dupIdx = list.findIndex(
      (f) => jaccard(f.keywords || tokenize(f.content), kw) >= 0.55,
    );
    if (dupIdx >= 0) {
      list[dupIdx] = {
        ...list[dupIdx],
        content: item.content,
        topic: item.topic || list[dupIdx].topic,
        keywords: kw,
        expiresAt: item.expiresAt || list[dupIdx].expiresAt,
      };
    } else {
      list.push({ ...item, keywords: kw });
    }
  }

  if (list.length > maxFollowups) {
    list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    list.length = maxFollowups;
  }

  return list;
}

/**
 * Compresses evicted older conversation turns into a bounded rolling summary.
 */
function foldConversationSummary(
  previousSummary = "",
  evictedMessages = [],
  maxChars = 1200,
) {
  if (!Array.isArray(evictedMessages) || !evictedMessages.length) {
    return previousSummary || "";
  }
  const snippets = [];
  for (let i = 0; i < evictedMessages.length; i++) {
    const msg = evictedMessages[i];
    if (!msg || typeof msg.content !== "string") continue;
    const text = msg.content.replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (msg.role === "user") {
      snippets.push("用户提到：" + text.slice(0, 70));
    } else if (msg.role === "assistant" && text.length >= 6) {
      snippets.push("Ruyi回应：" + text.slice(0, 60));
    }
  }
  if (!snippets.length) return previousSummary || "";
  const combined = [previousSummary?.trim(), snippets.join("；")]
    .filter(Boolean)
    .join("\n");
  if (combined.length <= maxChars) return combined;
  return combined.slice(combined.length - maxChars);
}

module.exports = {
  jaccard,
  isExpired,
  consolidateMemories,
  consolidateFollowups,
  foldConversationSummary,
};
