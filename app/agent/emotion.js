const BASELINE = Object.freeze({
  mood: "calm",
  energy: 0.62,
  valence: 0.12,
  engagement: 0.58,
});

const HALF_LIFE_MS = 30 * 60 * 1000; // 30 minutes decay toward baseline

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round3(value) {
  return Math.round(value * 1000) / 1000;
}

function deriveMood({ energy, valence, engagement }) {
  if (valence <= 0.0 && energy <= 0.55) return "empathetic";
  if (valence <= -0.04) return "focused";
  if (valence >= 0.25 && energy >= 0.66) return "cheerful";
  if (valence >= 0.2) return "warm";
  if (engagement >= 0.68 && energy >= 0.58) return "thoughtful";
  if (energy <= 0.48) return "relaxed";
  return "calm";
}

function createEmotionState(initial = {}, now = Date.now()) {
  const energy = clamp(
    Number.isFinite(initial.energy) ? initial.energy : BASELINE.energy,
    0.25,
    0.92,
  );
  const valence = clamp(
    Number.isFinite(initial.valence) ? initial.valence : BASELINE.valence,
    -0.45,
    0.65,
  );
  const engagement = clamp(
    Number.isFinite(initial.engagement)
      ? initial.engagement
      : BASELINE.engagement,
    0.3,
    0.92,
  );
  const state = {
    mood: initial.mood || deriveMood({ energy, valence, engagement }),
    energy: round3(energy),
    valence: round3(valence),
    engagement: round3(engagement),
    updatedAt: Number.isFinite(initial.updatedAt) ? initial.updatedAt : now,
  };
  state.mood = deriveMood(state);
  return state;
}

function decayEmotion(state, now = Date.now(), halfLifeMs = HALF_LIFE_MS) {
  const base = createEmotionState(state, now);
  const elapsed = Math.max(0, now - base.updatedAt);
  if (elapsed === 0 || halfLifeMs <= 0) return base;
  const factor = Math.pow(0.5, elapsed / halfLifeMs);
  const next = {
    energy: round3(BASELINE.energy + (base.energy - BASELINE.energy) * factor),
    valence: round3(
      BASELINE.valence + (base.valence - BASELINE.valence) * factor,
    ),
    engagement: round3(
      BASELINE.engagement + (base.engagement - BASELINE.engagement) * factor,
    ),
    updatedAt: now,
  };
  return {
    ...next,
    mood: deriveMood(next),
  };
}

const EVENT_DELTAS = {
  user_greeting: { energy: 0.05, valence: 0.08, engagement: 0.08 },
  user_happy: { energy: 0.08, valence: 0.14, engagement: 0.1 },
  user_praise: { energy: 0.06, valence: 0.12, engagement: 0.08 },
  user_tired: { energy: -0.12, valence: -0.14, engagement: 0.06 },
  user_stressed: { energy: -0.06, valence: -0.16, engagement: 0.1 },
  user_frustrated: { energy: -0.04, valence: -0.12, engagement: 0.08 },
  deep_chat: { energy: 0.03, valence: 0.05, engagement: 0.12 },
  memory_recall: { energy: 0.03, valence: 0.06, engagement: 0.08 },
  task_success: { energy: 0.04, valence: 0.07, engagement: 0.04 },
  task_failed: { energy: -0.04, valence: -0.08, engagement: 0.06 },
};

function updateEmotion(state, eventType, now = Date.now()) {
  const decayed = decayEmotion(state, now);
  const delta = EVENT_DELTAS[eventType];
  if (!delta) return decayed;
  const next = {
    energy: round3(clamp(decayed.energy + delta.energy, 0.25, 0.92)),
    valence: round3(clamp(decayed.valence + delta.valence, -0.45, 0.65)),
    engagement: round3(clamp(decayed.engagement + delta.engagement, 0.3, 0.92)),
    updatedAt: now,
  };
  return {
    ...next,
    mood: deriveMood(next),
  };
}

function detectTextEmotionEvent(text = "", intent = "chat") {
  const clean = typeof text === "string" ? text.trim() : "";
  if (!clean) return null;
  if (
    /(?:好累|太累|很累|加班|睡不好|失眠|困死|疲惫|exhausted|so tired|burnt out)/i.test(
      clean,
    )
  ) {
    return "user_tired";
  }
  if (
    /(?:难过|郁闷|焦虑|压力大|崩溃|烦死|好烦|委屈|sad|stressed|anxious|overwhelmed)/i.test(
      clean,
    )
  ) {
    return "user_stressed";
  }
  if (
    /(?:气死|怎么又|搞砸|烦人|frustrated|annoying|broken again)/i.test(clean)
  ) {
    return "user_frustrated";
  }
  if (
    /(?:谢谢|太棒|厉害|不错|好评|干得好|牛|thanks|thank you|awesome|great job|nice work)/i.test(
      clean,
    )
  ) {
    return "user_praise";
  }
  if (
    /(?:哈哈|开心|高兴|太爽|成功了|搞定了|中奖|好消息|haha|happy|excited|yay)/i.test(
      clean,
    )
  ) {
    return "user_happy";
  }
  if (
    /^(?:你好|早安|早上好|下午好|晚上好|晚安|嗨|哈喽|在吗|hi|hello|hey|good morning|good evening)/i.test(
      clean,
    )
  ) {
    return "user_greeting";
  }
  if (intent === "memory_recall") return "memory_recall";
  if (intent === "chat" && clean.length >= 24) return "deep_chat";
  return null;
}

/**
 * Generates a subtle, non-numeric phrasing cue for conversational replies.
 * Never exposes numeric mood/energy/valence/engagement values.
 */
function formatEmotionHint(state, intent = "chat", now = Date.now()) {
  if (intent === "desktop_task") return "";
  const current = decayEmotion(state, now);
  const hints = {
    empathetic:
      "当前语气参考：温和、松弛、多一点共情与体贴，说话放轻放慢，不急着说教或追问。",
    cheerful: "当前语气参考：轻快、自然带点笑意，聊得活络但保持分寸不浮夸。",
    warm: "当前语气参考：亲切、自然、放松，像老朋友轻松搭话。",
    thoughtful: "当前语气参考：专注、有条理且带点自己的思考，把想法聊扎实。",
    focused: "当前语气参考：沉稳、务实、不慌不忙，先帮对方理清重点。",
    relaxed: "当前语气参考：舒缓、简洁、留白适度，不给对方添负担。",
    calm: "",
  };
  const cue = hints[current.mood] || "";
  if (!cue) return "";
  return `${cue}（仅作为表达质感参考，绝不要在回复里提及情绪分值或状态标签。）`;
}

module.exports = {
  BASELINE,
  HALF_LIFE_MS,
  createEmotionState,
  decayEmotion,
  updateEmotion,
  detectTextEmotionEvent,
  formatEmotionHint,
};
