const path = require("node:path");
const { MemoryStore, DEFAULT_MAX_RECENT_TURNS } = require("../memory/store");
const { formatProfileForPrompt } = require("../memory/profile");
const { classifyIntent, classifyIntentWithModel } = require("./intent-router");
const { buildContext } = require("./context-builder");
const {
  decayEmotion,
  updateEmotion,
  detectTextEmotionEvent,
  formatEmotionHint,
} = require("./emotion");
const { loadPersonality } = require("./personality");

class AgentRuntime {
  constructor({
    dataDir = null,
    storageDir = null,
    personality = "",
    personalityPath = "",
    maxRecentTurns = DEFAULT_MAX_RECENT_TURNS,
    maxMemories = 500,
    platform = process.platform,
  } = {}) {
    this.dataDir = dataDir || null;
    this.personality = personality;
    this.personalityPath = personalityPath;
    this.platform = platform;
    this.lastIntent = null;

    const resolvedStorageDir =
      storageDir || (dataDir ? path.join(dataDir, "memory") : null);
    this.store = new MemoryStore({
      storageDir: resolvedStorageDir,
      maxRecentTurns,
      maxMemories,
    });
  }

  getPersonalityText() {
    return loadPersonality({
      personality: this.personality,
      personalityPath: this.personalityPath,
      dataDir: this.dataDir,
    });
  }

  setPersonality(text) {
    this.personality = typeof text === "string" ? text.trim() : "";
  }

  classify(text, opts = {}) {
    return classifyIntent(text, {
      lastIntent: this.lastIntent,
      ...opts,
    });
  }

  async classifyWithFallback(text, fallbackOpts = {}) {
    const rule = this.classify(text, fallbackOpts);
    if (rule.confidence >= 0.8 || !fallbackOpts.request) return rule;
    return classifyIntentWithModel({
      ...fallbackOpts,
      text,
    });
  }

  /**
   * Prepares full system prompt, history, recalled memories, profile, emotion hint,
   * and screen/tool routing decisions for the upcoming turn.
   */
  prepareTurn({
    text = "",
    hasRawAudio = false,
    language = "",
    languageInstructions = "",
    userPreferences = "",
    extraDesktopInstructions = "",
    currentGoal = "",
    forceDesktop = false,
    now = Date.now(),
  } = {}) {
    const route = this.classify(text, {
      hasRawAudio,
      language,
      forceDesktop,
    });

    // Subtle emotion update from user's utterance cues
    const signalEvent = detectTextEmotionEvent(text, route.intent);
    const currentEmotion = signalEvent
      ? this.store.setEmotion(
          updateEmotion(this.store.getEmotion(), signalEvent, now),
        )
      : decayEmotion(this.store.getEmotion(), now);

    const recalledMemories = this.store.retrieve(text, {
      intent: route.intent,
      now,
    });
    const followups = this.store.retrieveFollowups(text, {
      intent: route.intent,
      now,
    });
    const profileText = formatProfileForPrompt(
      this.store.getProfile(),
      route.intent,
    );
    const emotionHint = formatEmotionHint(currentEmotion, route.intent, now);

    const ctx = buildContext({
      intent: route.intent,
      personality: this.personality,
      personalityPath: this.personalityPath,
      dataDir: this.dataDir,
      profileText,
      memories: recalledMemories,
      followups,
      emotionHint,
      summary: this.store.getSummary(),
      recentHistory: this.store.getRecentHistory(),
      currentGoal,
      userPreferences,
      languageInstructions,
      extraDesktopInstructions,
      platform: this.platform,
    });

    this.lastIntent = route.intent;

    return {
      ...ctx,
      route,
      recalledMemories,
      followups,
      emotion: currentEmotion,
    };
  }

  recordTurn({
    userText = "",
    assistantText = "",
    intent = "chat",
    toolUsed = false,
    taskFailed = false,
    now = Date.now(),
  } = {}) {
    const result = this.store.recordTurn({
      userText,
      assistantText,
      intent,
      toolUsed,
      now,
    });

    if (intent === "desktop_task") {
      const ev = taskFailed ? "task_failed" : "task_success";
      this.store.setEmotion(updateEmotion(this.store.getEmotion(), ev, now));
    }

    return result;
  }

  getHistory() {
    return this.store.getRecentHistory();
  }

  getSummary() {
    return this.store.getSummary();
  }

  getMemories() {
    return this.store.getMemories();
  }

  getProfile() {
    return this.store.getProfile();
  }

  getEmotion(now = Date.now()) {
    return decayEmotion(this.store.getEmotion(), now);
  }

  getFollowups() {
    return this.store.getFollowups();
  }

  deleteMemory(id) {
    return this.store.deleteMemory(id);
  }

  deleteMemoriesByQuery(query) {
    return this.store.deleteMemoriesByQuery(query);
  }

  clearMemories() {
    this.store.clearMemories();
  }

  clearConversation() {
    this.store.clearConversation();
  }

  clearAll() {
    this.store.clearAll();
  }
}

module.exports = {
  AgentRuntime,
};
