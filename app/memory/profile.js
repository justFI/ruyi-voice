const { isExpired } = require("./consolidate");

function createEmptyProfile(now = Date.now()) {
  return {
    name: "",
    role: "",
    location: "",
    preferences: [],
    dislikes: [],
    habits: [],
    activeProjects: [],
    facts: [],
    updatedAt: now,
  };
}

/**
 * Rebuilds a clean user profile from the current active long-term memories.
 * Rebuilding ensures memory corrections and deletions stay consistent in the profile.
 */
function rebuildProfile(memories = [], now = Date.now()) {
  const profile = createEmptyProfile(now);
  const active = memories
    .filter((m) => m && m.content && !isExpired(m, now))
    .sort((a, b) => (b.importance || 0) - (a.importance || 0));

  for (const m of active) {
    if (m.subject === "user:name") {
      profile.name = m.content.replace(/^用户名字\/称呼是\s*/, "").trim();
      continue;
    }
    if (m.subject === "user:role") {
      profile.role = m.content.replace(/^用户的职业\/身份是\s*/, "").trim();
      continue;
    }
    if (m.subject === "user:location") {
      profile.location = m.content.replace(/^用户居住\/常驻在\s*/, "").trim();
      continue;
    }
    if (m.type === "preference") {
      if (m.polarity === "negative") {
        if (profile.dislikes.length < 10) profile.dislikes.push(m.content);
      } else {
        if (profile.preferences.length < 12)
          profile.preferences.push(m.content);
      }
      continue;
    }
    if (m.type === "habit") {
      if (profile.habits.length < 8) profile.habits.push(m.content);
      continue;
    }
    if (m.type === "project") {
      if (profile.activeProjects.length < 8) {
        profile.activeProjects.push(m.content);
      }
      continue;
    }
    if (m.type === "fact") {
      if (profile.facts.length < 10) profile.facts.push(m.content);
    }
  }

  return profile;
}

/**
 * Renders a compact prompt block summarizing the user profile.
 */
function formatProfileForPrompt(profile, intent = "chat") {
  if (!profile || typeof profile !== "object") return "";
  const lines = [];
  const basics = [];
  if (profile.name) basics.push(`称呼：${profile.name}`);
  if (profile.role) basics.push(`身份：${profile.role}`);
  if (profile.location) basics.push(`常驻：${profile.location}`);
  if (basics.length) lines.push(basics.join("；"));

  if (intent === "desktop_task") {
    // Keep desktop task prompts focused and compact
    if (profile.preferences?.length) {
      lines.push("偏好：" + profile.preferences.slice(0, 3).join("；"));
    }
    if (profile.activeProjects?.length) {
      lines.push("当前项目：" + profile.activeProjects.slice(0, 2).join("；"));
    }
  } else {
    if (profile.preferences?.length) {
      lines.push("喜欢/偏好：" + profile.preferences.slice(0, 6).join("；"));
    }
    if (profile.dislikes?.length) {
      lines.push("不太喜欢：" + profile.dislikes.slice(0, 4).join("；"));
    }
    if (profile.habits?.length) {
      lines.push("习惯：" + profile.habits.slice(0, 4).join("；"));
    }
    if (profile.activeProjects?.length) {
      lines.push(
        "正在做的事：" + profile.activeProjects.slice(0, 4).join("；"),
      );
    }
    if (profile.facts?.length) {
      lines.push("其他了解：" + profile.facts.slice(0, 4).join("；"));
    }
  }

  if (!lines.length) return "";
  return "关于用户的画像：\n" + lines.map((l) => `- ${l}`).join("\n");
}

module.exports = {
  createEmptyProfile,
  rebuildProfile,
  formatProfileForPrompt,
};
