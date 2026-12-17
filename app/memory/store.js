const fs = require("node:fs");
const path = require("node:path");
const { extractFromTurn, tokenize } = require("./extract");
const {
  consolidateMemories,
  consolidateFollowups,
  foldConversationSummary,
  jaccard,
} = require("./consolidate");
const { retrieveMemories, retrieveFollowups } = require("./retrieve");
const { createEmptyProfile, rebuildProfile } = require("./profile");
const { createEmotionState } = require("../agent/emotion");

const DEFAULT_MAX_RECENT_TURNS = 24; // 48 messages (user + assistant)
const PLACEHOLDER_USER_MESSAGES = new Set(["Previous spoken request"]);

function atomicWriteJson(filePath, data) {
  if (!filePath) return;
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function safeReadJson(filePath, fallback) {
  if (!filePath || !fs.existsSync(filePath)) return fallback;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function sanitizeText(value) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  if (PLACEHOLDER_USER_MESSAGES.has(trimmed)) return "";
  // Never persist base64 screenshot payloads
  if (/data:image\/[a-z0-9.+-]+;base64,/i.test(trimmed)) {
    return trimmed
      .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, "")
      .trim();
  }
  return trimmed;
}

class MemoryStore {
  constructor({
    storageDir = null,
    maxRecentTurns = DEFAULT_MAX_RECENT_TURNS,
    maxMemories = 500,
  } = {}) {
    this.storageDir = storageDir ? path.resolve(storageDir) : null;
    this.maxRecentTurns = Math.max(20, maxRecentTurns);
    this.maxMemories = maxMemories;

    this.files = this.storageDir
      ? {
          conversation: path.join(this.storageDir, "conversation.json"),
          memories: path.join(this.storageDir, "memories.json"),
          profile: path.join(this.storageDir, "profile.json"),
          emotion: path.join(this.storageDir, "emotion.json"),
          followups: path.join(this.storageDir, "followups.json"),
        }
      : null;

    this.recentMessages = [];
    this.conversationSummary = "";
    this.memories = [];
    this.profile = createEmptyProfile();
    this.emotion = createEmotionState();
    this.followups = [];

    this.load();
  }

  load() {
    if (!this.files) return;
    const conv = safeReadJson(this.files.conversation, null);
    if (conv && typeof conv === "object") {
      this.recentMessages = Array.isArray(conv.recentMessages)
        ? conv.recentMessages
            .filter(
              (m) =>
                m &&
                (m.role === "user" || m.role === "assistant") &&
                typeof m.content === "string" &&
                sanitizeText(m.content),
            )
            .map((m) => ({
              role: m.role,
              content: sanitizeText(m.content),
              at: Number(m.at) || Date.now(),
            }))
        : [];
      this.conversationSummary =
        typeof conv.summary === "string" ? conv.summary : "";
    }

    const mems = safeReadJson(this.files.memories, null);
    if (Array.isArray(mems)) {
      this.memories = consolidateMemories([], mems, {
        maxMemories: this.maxMemories,
      });
    }

    const savedProfile = safeReadJson(this.files.profile, null);
    if (savedProfile && typeof savedProfile === "object") {
      this.profile = { ...createEmptyProfile(), ...savedProfile };
    } else if (this.memories.length) {
      this.profile = rebuildProfile(this.memories);
    }

    const savedEmotion = safeReadJson(this.files.emotion, null);
    if (savedEmotion && typeof savedEmotion === "object") {
      this.emotion = createEmotionState(savedEmotion);
    }

    const savedFollowups = safeReadJson(this.files.followups, null);
    if (Array.isArray(savedFollowups)) {
      this.followups = consolidateFollowups([], savedFollowups, []);
    }
  }

  saveConversation() {
    if (!this.files) return;
    try {
      atomicWriteJson(this.files.conversation, {
        summary: this.conversationSummary,
        recentMessages: this.recentMessages,
        updatedAt: Date.now(),
      });
    } catch {}
  }

  saveMemories() {
    if (!this.files) return;
    try {
      atomicWriteJson(this.files.memories, this.memories);
      atomicWriteJson(this.files.profile, this.profile);
    } catch {}
  }

  saveEmotion() {
    if (!this.files) return;
    try {
      atomicWriteJson(this.files.emotion, this.emotion);
    } catch {}
  }

  saveFollowups() {
    if (!this.files) return;
    try {
      atomicWriteJson(this.files.followups, this.followups);
    } catch {}
  }

  getRecentHistory() {
    return this.recentMessages.map(({ role, content }) => ({ role, content }));
  }

  getSummary() {
    return this.conversationSummary;
  }

  getMemories() {
    return this.memories.map((m) => ({ ...m }));
  }

  getProfile() {
    return { ...this.profile };
  }

  getEmotion() {
    return { ...this.emotion };
  }

  setEmotion(nextEmotion) {
    this.emotion = createEmotionState(nextEmotion);
    this.saveEmotion();
    return this.getEmotion();
  }

  getFollowups() {
    return this.followups.map((f) => ({ ...f }));
  }

  /**
   * Appends a completed turn to short-term history (skipping placeholder audio turns),
   * folds overflow turns into rolling summary, and extracts/consolidates long-term memories.
   */
  recordTurn({
    userText = "",
    assistantText = "",
    intent = "chat",
    toolUsed = false,
    now = Date.now(),
  } = {}) {
    const cleanUser = sanitizeText(userText);
    const cleanAssistant = sanitizeText(assistantText);

    // Only store real user/assistant text; never write "Previous spoken request" placeholders.
    if (cleanUser && cleanAssistant) {
      this.recentMessages.push(
        { role: "user", content: cleanUser, at: now },
        { role: "assistant", content: cleanAssistant, at: now },
      );
    } else if (cleanUser && !cleanAssistant) {
      this.recentMessages.push({ role: "user", content: cleanUser, at: now });
    }

    const maxMessages = this.maxRecentTurns * 2;
    if (this.recentMessages.length > maxMessages) {
      const overflowCount = this.recentMessages.length - maxMessages;
      const evicted = this.recentMessages.splice(0, overflowCount);
      this.conversationSummary = foldConversationSummary(
        this.conversationSummary,
        evicted,
      );
    }
    this.saveConversation();

    // Long-term memory & follow-up extraction
    const extracted = extractFromTurn({
      userText: cleanUser,
      assistantText: cleanAssistant,
      intent,
      toolUsed,
      now,
    });

    let memoriesChanged = false;
    let deletedCount = 0;

    if (extracted.forgetQueries.length) {
      for (const q of extracted.forgetQueries) {
        deletedCount += this.deleteMemoriesByQuery(q, { persist: false });
      }
      if (deletedCount > 0) memoriesChanged = true;
    }

    if (extracted.memories.length) {
      this.memories = consolidateMemories(this.memories, extracted.memories, {
        now,
        maxMemories: this.maxMemories,
      });
      memoriesChanged = true;
    }

    if (memoriesChanged) {
      this.profile = rebuildProfile(this.memories, now);
      this.saveMemories();
    }

    if (
      extracted.followups.length ||
      extracted.resolvedFollowupQueries.length
    ) {
      this.followups = consolidateFollowups(
        this.followups,
        extracted.followups,
        extracted.resolvedFollowupQueries,
        { now },
      );
      this.saveFollowups();
    }

    return {
      addedMemories: extracted.memories.length,
      deletedMemories: deletedCount,
      addedFollowups: extracted.followups.length,
    };
  }

  /**
   * Manually adds or updates one or more long-term memory records.
   */
  upsertMemories(items = [], now = Date.now()) {
    this.memories = consolidateMemories(this.memories, items, {
      now,
      maxMemories: this.maxMemories,
    });
    this.profile = rebuildProfile(this.memories, now);
    this.saveMemories();
    return this.getMemories();
  }

  retrieve(query, { intent = "chat", limit, now = Date.now() } = {}) {
    const recalled = retrieveMemories(this.memories, query, {
      intent,
      limit,
      now,
    });
    if (recalled.length) {
      const ids = new Set(recalled.map((m) => m.id));
      for (const m of this.memories) {
        if (ids.has(m.id)) m.lastUsedAt = now;
      }
      this.saveMemories();
    }
    return recalled;
  }

  retrieveFollowups(
    query,
    { intent = "chat", limit = 1, now = Date.now() } = {},
  ) {
    const items = retrieveFollowups(this.followups, query, {
      intent,
      limit,
      now,
    });
    if (items.length) {
      const ids = new Set(items.map((f) => f.id));
      for (const f of this.followups) {
        if (ids.has(f.id)) f.lastMentionedAt = now;
      }
      this.saveFollowups();
    }
    return items;
  }

  deleteMemory(id) {
    const before = this.memories.length;
    this.memories = this.memories.filter((m) => m.id !== id);
    const removed = before - this.memories.length;
    if (removed > 0) {
      this.profile = rebuildProfile(this.memories);
      this.saveMemories();
    }
    return removed > 0;
  }

  deleteMemoriesByQuery(query, { persist = true } = {}) {
    const clean = typeof query === "string" ? query.trim().toLowerCase() : "";
    if (!clean) return 0;
    const queryTokens = tokenize(clean);
    const before = this.memories.length;
    this.memories = this.memories.filter((m) => {
      const contentLower = (m.content || "").toLowerCase();
      const subjectLower = (m.subject || "").toLowerCase();
      if (contentLower.includes(clean) || subjectLower.includes(clean)) {
        return false;
      }
      if (
        queryTokens.length &&
        jaccard(queryTokens, m.keywords || tokenize(contentLower)) >= 0.3
      ) {
        return false;
      }
      return true;
    });
    const removed = before - this.memories.length;
    if (removed > 0 && persist) {
      this.profile = rebuildProfile(this.memories);
      this.saveMemories();
    }
    return removed;
  }

  clearMemories() {
    this.memories = [];
    this.profile = createEmptyProfile();
    this.followups = [];
    this.saveMemories();
    this.saveFollowups();
  }

  clearConversation() {
    this.recentMessages = [];
    this.conversationSummary = "";
    this.saveConversation();
  }

  clearAll() {
    this.recentMessages = [];
    this.conversationSummary = "";
    this.memories = [];
    this.profile = createEmptyProfile();
    this.emotion = createEmotionState();
    this.followups = [];
    this.saveConversation();
    this.saveMemories();
    this.saveEmotion();
    this.saveFollowups();
  }
}

module.exports = {
  MemoryStore,
  DEFAULT_MAX_RECENT_TURNS,
  sanitizeText,
};
