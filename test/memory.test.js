const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { MemoryStore } = require("../app/memory/store");
const { makeMemory } = require("../app/memory/extract");
const { formatProfileForPrompt } = require("../app/memory/profile");
const { AgentRuntime } = require("../app/agent");

function tempDir(prefix = "ruyi-memory-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("extracts typed memories with full metadata, deduplicates, updates corrections, expires stale items, and supports delete/clear", () => {
  const dir = tempDir();
  const t0 = 1_700_000_000_000;
  try {
    const store = new MemoryStore({ storageDir: dir });

    // Extract initial preference, fact, and project
    store.recordTurn({
      userText: "我叫陈默，平时喜欢喝美式咖啡，最近在做个人知识库项目",
      assistantText: "记住了，陈默。",
      intent: "chat",
      now: t0,
    });

    let mems = store.getMemories();
    assert.ok(mems.length >= 3);
    for (const m of mems) {
      assert.ok(m.id);
      assert.ok(m.type);
      assert.ok(m.subject);
      assert.ok(m.content);
      assert.equal(typeof m.importance, "number");
      assert.equal(typeof m.confidence, "number");
      assert.equal(typeof m.source, "string");
      assert.equal(typeof m.createdAt, "number");
      assert.equal(typeof m.lastUsedAt, "number");
    }

    // Deduplication: repeating same preference must not create duplicate entries
    const countBeforeDup = mems.length;
    store.recordTurn({
      userText: "我平时喜欢喝美式咖啡",
      assistantText: "嗯，美式提神。",
      intent: "chat",
      now: t0 + 10_000,
    });
    assert.equal(store.getMemories().length, countBeforeDup);

    // Correction / update: switching drink updates the existing pref:drink entry
    store.recordTurn({
      userText: "我现在改喝燕麦拿铁了",
      assistantText: "好的，换成燕麦拿铁了。",
      intent: "chat",
      now: t0 + 20_000,
    });
    const drinkMems = store
      .getMemories()
      .filter((m) => m.subject === "pref:drink");
    assert.equal(drinkMems.length, 1);
    assert.match(drinkMems[0].content, /燕麦拿铁/);

    // Profile stays synchronized with updated memories
    const profile = store.getProfile();
    assert.equal(profile.name, "陈默");
    assert.ok(profile.preferences.some((p) => p.includes("燕麦拿铁")));
    assert.ok(!profile.preferences.some((p) => p.includes("美式咖啡")));
    assert.match(formatProfileForPrompt(profile), /陈默/);

    // Expiration: add an already-expiring episode and verify consolidation prunes it
    const ephemeral = makeMemory({
      type: "episode",
      subject: "episode:temp_test",
      content: "临时测试事件",
      now: t0,
      expiresAt: t0 + 5000,
    });
    store.upsertMemories([ephemeral], t0 + 1000);
    assert.ok(
      store.getMemories().some((m) => m.subject === "episode:temp_test"),
    );
    store.upsertMemories([], t0 + 10_000);
    assert.ok(
      !store.getMemories().some((m) => m.subject === "episode:temp_test"),
      "expired memory must be pruned",
    );

    // Delete single memory by ID
    const target = store.getMemories().find((m) => m.subject === "pref:drink");
    assert.equal(store.deleteMemory(target.id), true);
    assert.ok(!store.getMemories().some((m) => m.id === target.id));
    assert.ok(
      !store.getProfile().preferences.some((p) => p.includes("燕麦拿铁")),
      "profile must reflect memory deletion",
    );

    // Explicit conversational forget command
    store.recordTurn({
      userText: "忘掉关于个人知识库的记忆",
      assistantText: "已经帮你清掉了。",
      intent: "memory_recall",
      now: t0 + 30_000,
    });
    assert.ok(
      !store.getMemories().some((m) => m.content.includes("个人知识库")),
    );

    // Clear all memories
    store.clearMemories();
    assert.equal(store.getMemories().length, 0);
    assert.equal(store.getProfile().name, "");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("short-term history keeps >=20 turns, folds overflow into rolling summary, never stores screenshots, and reloads from disk", () => {
  const dir = tempDir();
  try {
    const store = new MemoryStore({ storageDir: dir, maxRecentTurns: 20 });

    for (let i = 1; i <= 25; i++) {
      store.recordTurn({
        userText: `第 ${i} 轮聊天内容 data:image/jpeg;base64,AAAA1234`,
        assistantText: `第 ${i} 轮回复`,
        intent: "chat",
      });
    }

    const recent = store.getRecentHistory();
    assert.equal(
      recent.length,
      40,
      "must retain at least 20 turns (40 messages)",
    );
    assert.ok(
      store.getSummary().includes("第 1 轮聊天内容"),
      "overflow turns must be folded into rolling summary",
    );
    assert.ok(
      !JSON.stringify(recent).includes("data:image/jpeg"),
      "must never persist base64 screenshot data",
    );
    assert.ok(!store.getSummary().includes("data:image/jpeg"));

    // Reload from disk in a new store instance
    const reloaded = new MemoryStore({ storageDir: dir, maxRecentTurns: 20 });
    assert.equal(reloaded.getRecentHistory().length, 40);
    assert.equal(reloaded.getSummary(), store.getSummary());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("tracks unfinished follow-up topics passively and surfaces them only on related future turns", () => {
  const dir = tempDir();
  const t0 = 1_700_000_000_000;
  try {
    const agent = new AgentRuntime({ dataDir: dir });

    agent.recordTurn({
      userText: "周报架构方案还没想好，明天再继续聊",
      assistantText: "行，先放一放，明天接着看。",
      intent: "chat",
      now: t0,
    });

    assert.equal(agent.getFollowups().length, 1);

    // Unrelated desktop task must NOT surface follow-up
    const taskCtx = agent.prepareTurn({
      text: "帮我点击左上角关闭按钮",
      now: t0 + 3600_000,
    });
    assert.equal(taskCtx.followups.length, 0);

    // Related future chat surfaces the follow-up naturally in context
    const chatCtx = agent.prepareTurn({
      text: "我们来继续看看周报架构方案吧",
      now: t0 + 3600_000,
    });
    assert.equal(chatCtx.followups.length, 1);
    assert.match(chatCtx.systemPrompt, /周报架构方案/);

    // Completing the topic resolves the follow-up
    agent.recordTurn({
      userText: "周报架构方案已经搞定了",
      assistantText: "太好了。",
      intent: "chat",
      now: t0 + 7200_000,
    });
    assert.equal(agent.getFollowups().length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
