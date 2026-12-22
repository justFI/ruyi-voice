const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { setImmediate: flush } = require("node:timers/promises");
const { Gemini } = require("../app/gemini");
const {
  defaults,
  saveConfig,
  credentials,
  readKey,
} = require("../app/providers");

const image = "data:image/jpeg;base64,";
const blue = image + "Ymx1ZQ==",
  red = image + "cmVk";
const label = [{ action: "label", x: 500, y: 500, text: "Red" }];
const call = { id: "one", name: "desktop", args: { steps: label } };
class Socket extends EventEmitter {
  readyState = 0;
  sent = [];
  constructor(url, options) {
    super();
    this.url = url;
    this.headers = options.headers;
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  send(json) {
    assert.equal(this.readyState, 1);
    this.sent.push(JSON.parse(json));
  }
  message(event) {
    this.emit("message", Buffer.from(JSON.stringify(event)));
  }
  close() {
    this.readyState = 3;
    this.emit("close", 1000);
  }
}
function setup(t, provider = "gemini", options = {}) {
  const actions = [],
    answers = [],
    errors = [],
    status = [];
  let cancelled = 0;
  const bot = new Gemini(
    provider === "gemini" ? "google-test" : "sk-or-test",
    {
      provider,
      model: defaults[provider],
      preferences: "test preferences",
      frame: async () => blue,
      arm() {},
      cancel() {
        cancelled++;
      },
      status: (s) => status.push(s),
      done: (s) => answers.push(s),
      error: (s) => errors.push(s),
      act: async (steps) => {
        actions.push(steps);
        return "Executed";
      },
      ...options,
    },
    Socket,
  );
  t.after(() => bot.close());
  return { bot, actions, answers, errors, status, cancelled: () => cancelled };
}
async function start(bot) {
  const ready = bot.voiceReady();
  const ws = bot.ws;
  ws.open();
  if (!bot.direct) ws.message({ type: "session.created" });
  assert.equal(ws.sent.length, 1);
  ws.message(bot.direct ? { setupComplete: {} } : { type: "session.updated" });
  await ready;
  return ws;
}
test("Google setup blocks media until handshake and typed input starts no background capture", async (t) => {
  const { bot, answers } = setup(t);
  const asking = bot.ask("What color?");
  const ws = bot.ws;
  ws.open();
  bot.audio(Buffer.alloc(640));
  await flush();
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.headers, undefined);
  assert.equal(new URL(ws.url).hostname, "generativelanguage.googleapis.com");
  const config = ws.sent[0].setup;
  assert.equal(config.model, "models/gemini-4-live");
  assert.equal(
    config.tools[0].functionDeclarations[0].behavior,
    "NON_BLOCKING",
  );
  assert.match(config.systemInstruction.parts[0].text, /test preferences/);
  assert.deepEqual(config.contextWindowCompression, { slidingWindow: {} });
  ws.message({ setupComplete: {} });
  await asking;
  assert.deepEqual(ws.sent[1].clientContent.turns[0].parts, [
    { inlineData: { mimeType: "image/jpeg", data: "Ymx1ZQ==" } },
    { text: "What color?" },
  ]);
  assert(!bot.screen.timer);
  ws.message({
    serverContent: {
      outputTranscription: { text: "Blue." },
      turnComplete: true,
    },
  });
  assert.deepEqual(answers, ["Blue."]);
});
test("live video suppresses duplicate frames and keeps streaming while a tool runs", async (t) => {
  let view = blue,
    release;
  const { bot, answers, errors } = setup(t, "gemini", {
    frame: async () => view,
    act: () => new Promise((resolve) => (release = resolve)),
  });
  const ws = await start(bot);
  bot.audio(Buffer.alloc(640));
  await flush();
  const videos = () => ws.sent.filter((s) => s.realtimeInput?.video);
  assert.equal(videos().length, 1);
  ws.message({ voiceActivity: { type: "ACTIVITY_END" } });
  ws.message({ toolCall: { functionCalls: [call] } });
  ws.message({ serverContent: { turnComplete: true } });
  bot.audio(Buffer.alloc(640));
  assert.equal(
    ws.sent.at(-1).realtimeInput.audio.mimeType,
    "audio/pcm;rate=16000",
  );
  assert.deepEqual(answers, []);
  view = red;
  // Force a sample while the tool is pending, respecting the one-second limit.
  const before = bot.screen.lastSent;
  await bot.screen.update();
  assert(performance.now() - before >= 900);
  assert.equal(videos().length, 2);
  assert.equal(videos()[1].realtimeInput.video.data, "cmVk");
  release("Applied");
  await flush();
  await bot.screen.reading;
  await flush();
  assert.equal(videos().length, 2);
  assert.equal(ws.sent.at(-1).toolResponse.functionResponses[0].id, call.id);
  assert.equal(
    ws.sent.at(-1).toolResponse.functionResponses[0].parts[0].inlineData.data,
    "cmVk",
  );
  ws.message({
    serverContent: {
      outputTranscription: { text: "Applied." },
      turnComplete: true,
    },
  });
  assert.deepEqual(answers, ["Applied."]);
  assert.deepEqual(errors, []);
});
test("OpenRouter uses a bearer key, 24 kHz and one tool reply per completed call", async (t) => {
  const { bot, answers, actions, errors } = setup(t, "routerlive");
  const ws = await start(bot);
  assert.equal(new URL(ws.url).hostname, "openrouter.ai");
  assert(!ws.url.includes("sk-or-"));
  assert.equal(ws.headers.Authorization, "Bearer sk-or-test");
  assert.equal(ws.sent[0].session.audio.input.format.rate, 24000);
  bot.audio(Buffer.alloc(960));
  await flush();
  assert.equal(ws.sent[1].type, "input_audio_buffer.append");
  assert.equal(ws.sent[2].item.content[0].image_url, blue);
  const item = {
    type: "function_call",
    name: "desktop",
    status: "completed",
    call_id: "a",
    arguments: JSON.stringify({ steps: label }),
  };
  const response = {
    type: "response.done",
    response: { status: "completed", output: [item] },
  };
  ws.message(response);
  assert.deepEqual(actions, [], "a frame alone must never cause input");
  ws.message({ type: "input_audio_buffer.speech_stopped" });
  ws.message({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "Label the screen",
  });
  ws.message({ type: "response.output_item.done", item });
  ws.message(response);
  ws.message(response);
  assert.deepEqual(actions, [label]);
  await flush();
  await bot.screen.reading;
  await flush();
  assert.equal(ws.sent.at(-2).item.call_id, "a");
  assert.equal(ws.sent.at(-1).type, "response.create");
  ws.message({
    type: "response.output_audio_transcript.delta",
    delta: "Done.",
  });
  ws.message({ type: "response.done", response: { status: "completed" } });
  assert.deepEqual(answers, ["Done."]);
  assert.deepEqual(errors, []);
});
test("an invalid later call prevents the entire group from running", async (t) => {
  const { bot, actions, errors } = setup(t);
  const ws = await start(bot);
  await bot.ask("test");
  ws.message({
    toolCall: {
      functionCalls: [
        call,
        { ...call, id: "two", args: { steps: [{ action: "unknown" }] } },
      ],
    },
  });
  await flush();
  assert.deepEqual(actions, []);
  assert.match(errors[0], /Unsupported action/);
  assert.equal(ws.readyState, 3);
});
test("tool cancellation aborts in-flight work and late tool feedback", async (t) => {
  let release;
  const { bot, cancelled, errors } = setup(t, "gemini", {
    act: () => new Promise((resolve) => (release = resolve)),
  });
  const ws = await start(bot);
  await bot.ask("test");
  ws.message({ toolCall: { functionCalls: [call] } });
  ws.message({ toolCallCancellation: { ids: ["one"] } });
  release("Late");
  await flush();
  assert.equal(cancelled(), 1);
  assert(!ws.sent.some((e) => e.toolResponse));
  assert.deepEqual(errors, []);
});
test("Stop discards in-flight frames, pending setup and later socket events", async (t) => {
  let release;
  const { bot, actions } = setup(t, "gemini", {
    frame: () => new Promise((resolve) => (release = resolve)),
  });
  const ws = await start(bot);
  bot.audio(Buffer.alloc(640));
  const sent = ws.sent.length;
  bot.close();
  release(blue);
  bot.audio(Buffer.alloc(640));
  ws.message({ voiceActivity: { type: "ACTIVITY_END" } });
  ws.message({ toolCall: { functionCalls: [call] } });
  await flush();
  assert.equal(ws.sent.length, sent);
  assert.deepEqual(actions, []);
  const other = setup(t).bot;
  const connecting = other.voiceReady();
  other.close();
  await connecting;
  assert(!other.ready);
});
test("Google refreshes only an idle session and ignores old socket messages", async (t) => {
  const { bot, actions } = setup(t);
  const ws = await start(bot);
  ws.message({
    sessionResumptionUpdate: { resumable: true, newHandle: "resume-test" },
  });
  ws.message({ goAway: { timeLeft: "10s" } });
  const next = bot.ws;
  assert.notEqual(next, ws);
  next.open();
  assert.equal(next.sent[0].setup.sessionResumption.handle, "resume-test");
  next.message({ setupComplete: {} });
  await bot.ask("test");
  ws.message({ toolCall: { functionCalls: [call] } });
  assert.deepEqual(actions, []);
});
test("connection errors never echo upstream data or API keys", async (t) => {
  const { bot } = setup(t);
  const p = bot.voiceReady();
  bot.ws.emit("error", Error(bot.ws.url));
  await assert.rejects(
    p,
    (e) => e.message.includes("failed") && !e.message.includes("google-test"),
  );
});
test("OpenRouter uses its existing key and Google uses a separate key", () => {
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s),
    decryptString: (b) => b.toString(),
  };
  const prefs = {
    provider: "routerlive",
    model: defaults.routerlive,
    key: "sk-or-example",
    preferences: "",
  };
  const r = saveConfig({}, prefs, storage, {});
  const g = {
    ...prefs,
    provider: "gemini",
    model: defaults.gemini,
    key: "google-secret",
  };
  const both = saveConfig(r, g, storage, {});
  assert.equal(readKey("openrouter", both, storage, {}), prefs.key);
  assert.equal(readKey("routerlive", both, storage, {}), prefs.key);
  assert.equal(readKey("gemini", both, storage, {}), g.key);
  assert.equal(
    readKey("gemini", both, storage, { GEMINI_API_KEY: "direct" }),
    "direct",
  );
  assert(!JSON.stringify(credentials(both, {})).includes(g.key));
  assert.throws(
    () => saveConfig(r, { ...g, key: prefs.key }, storage, {}),
    /Google/,
  );
  assert.throws(
    () => saveConfig(r, { ...prefs, key: g.key }, storage, {}),
    /OpenRouter/,
  );
  assert.throws(
    () => saveConfig(r, { ...g, model: prefs.model }, storage, {}),
    /model/,
  );
});

test("Gemini streams an answer to the bar before waiting for the audio turn to end", async (t) => {
  const previews = [];
  const { bot, answers, status } = setup(t, "gemini", {
    preview: (s) => previews.push(s),
  });
  const ws = await start(bot);
  await bot.ask("How much flour?");
  ws.message({ serverContent: { outputTranscription: { text: "500" } } });
  ws.message({ serverContent: { outputTranscription: { text: " grams." } } });
  assert.deepEqual(previews, ["500"]);
  assert.equal(status.at(-1), "500 grams.");
  assert.deepEqual(answers, []);
  ws.message({ serverContent: { turnComplete: true } });
  assert.deepEqual(answers, ["500 grams."]);
  ws.message({ serverContent: { outputTranscription: { text: "late" } } });
  assert.deepEqual(previews, ["500"]);
});

test("a fresh tool ID cannot repeat a desktop input within a turn, but the next request can", async (t) => {
  const { bot, actions, answers } = setup(t);
  const ws = await start(bot);
  await bot.ask("Show the next paragraph");
  const scroll = async (id, step) => {
    ws.message({
      toolCall: {
        functionCalls: [{ id, name: "desktop", args: { steps: [step] } }],
      },
    });
    await flush();
    ws.message({ serverContent: { turnComplete: true } });
  };
  const step = { action: "scroll", dy: 600 };
  await scroll("a", step);
  await scroll("b", { dy: 600, action: "scroll" });
  assert.equal(actions.length, 1);
  assert.match(
    ws.sent.at(-1).toolResponse.functionResponses[0].response.output,
    /duplicate was skipped/,
  );
  await scroll("c", step);
  assert.equal(actions.length, 1);
  assert.match(answers.at(-1), /Paused/);
  await bot.ask("Scroll down again");
  await scroll("d", step);
  assert.equal(actions.length, 2);
});

test("a final scroll transcript corrects direction, then closes the turn without a second input", async (t) => {
  const { bot, actions, answers } = setup(t);
  const ws = await start(bot);
  bot.audio(Buffer.alloc(640));
  await flush();
  ws.message({ serverContent: { inputTranscription: { text: "Scroll up." } } });
  ws.message({ voiceActivity: { type: "ACTIVITY_END" } });
  assert.equal(actions.length, 0);
  const scroll = {
    name: "desktop",
    id: "scroll",
    args: {
      steps: [
        { action: "scroll", dy: 600 },
        { action: "press", text: "space" },
      ],
    },
  };
  ws.message({ toolCall: { functionCalls: [scroll] } });
  await flush();
  assert.deepEqual(actions, [[{ action: "scroll", dy: -600 }]]);
  assert.deepEqual(answers, ["Done"]);
  assert.equal(
    ws.sent.at(-1).toolResponse.functionResponses[0].scheduling,
    "SILENT",
  );
  ws.message({ toolCall: { functionCalls: [{ ...scroll, id: "later" }] } });
  assert.equal(actions.length, 1);
});

test("exact OpenRouter voice actions return a result without another response request", async (t) => {
  const { bot, actions } = setup(t, "routerlive");
  const ws = await start(bot);
  bot.audio(Buffer.alloc(960));
  await flush();
  ws.message({
    type: "conversation.item.input_audio_transcription.completed",
    transcript: "Press space.",
  });
  ws.message({
    type: "response.done",
    response: {
      status: "completed",
      output: [
        {
          type: "function_call",
          name: "desktop",
          status: "completed",
          call_id: "abc",
          arguments: JSON.stringify({
            steps: [{ action: "press", text: "enter" }],
          }),
        },
      ],
    },
  });
  await flush();
  assert.deepEqual(actions, [[{ action: "press", text: "space" }]]);
  assert.equal(ws.sent.at(-1).item.type, "function_call_output");
  assert(!ws.sent.some((e) => e.type === "response.create"));
});

test("the label reader can relocate a mark but cannot authorize a click", async (t) => {
  const { bot, actions, errors } = setup(t, "gemini", {
    findLabel: async (frame, target) => {
      assert.equal(frame, blue);
      assert.equal(target, "Play button");
      return { x: 400, y: 700 };
    },
  });
  const ws = await start(bot);
  await bot.ask("Point to the Play button.");
  ws.message({ toolCall: { functionCalls: [call] } });
  await flush();
  assert.deepEqual(actions, [
    [{ action: "label", text: "Play button", x: 400, y: 700 }],
  ]);
  await bot.ask("Point to the Play button.");
  ws.message({
    toolCall: {
      functionCalls: [
        {
          ...call,
          id: "two",
          args: { steps: [{ action: "click", x: 500, y: 500 }] },
        },
      ],
    },
  });
  await flush();
  assert.equal(actions.length, 1);
  assert.match(errors[0], /pointing request/);
});

test("Stop while checking a label prevents a late mark", async (t) => {
  let release, signal;
  const { bot, actions } = setup(t, "gemini", {
    findLabel: (image, text, abort) => {
      signal = abort;
      return new Promise((resolve) => {
        release = resolve;
      });
    },
  });
  const ws = await start(bot);
  await bot.ask("Point to the Play button.");
  ws.message({ toolCall: { functionCalls: [call] } });
  bot.close();
  assert(signal.aborted);
  release({ x: 345, y: 123 });
  await flush();
  assert.equal(actions.length, 0);
});

test("only unique, confident, whole lines can refine a label", () => {
  const { matchLabel } = require("../app/pointing");
  const word = {
    text: "Pause",
    confidence: 0.91,
    flags: 3,
    rect: { left: 5, right: 25, top: 30, bottom: 50 },
  };
  const find = (words) => matchLabel(words, "the pause button", 100, 200);
  assert.deepEqual(find([word]), { x: 150, y: 200 });
  assert.equal(find([word, word]), null);
  assert.equal(find([{ ...word, confidence: 0.3 }]), null);
  assert.equal(find([{ ...word, flags: 1, text: "Press" }, word]), null);
  assert.equal(find([{ ...word, text: "Paused" }]), null);
});

test("Gemini Live emits step traces, persists long-term memory, and feeds Decision 2 progress guidance", async (t) => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { AgentRuntime } = require("../app/agent");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ruyi-gemini-upgrade-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const agent = new AgentRuntime({ dataDir: dir });
  agent.recordTurn({
    userText: "我叫阿辉，平时喜欢看科技资讯",
    assistantText: "记住了，阿辉。",
    intent: "chat",
  });

  const traces = [];
  const decisionCalls = [];
  const { bot, answers, errors } = setup(t, "gemini", {
    agent,
    activeApp: async () => "Google Chrome",
    getGeminiKey: () => "google-decision-key",
    trace: (line) => traces.push(line),
    request: async (url, init) => {
      decisionCalls.push({ url, body: JSON.parse(init.body) });
      const stuckRound = decisionCalls.length >= 2;
      return new Response(
        JSON.stringify({
          answers: {
            goal_status: { choice: stuckRound ? "STUCK" : "CONTINUE" },
            next_action: {
              choice: stuckRound ? "KEYBOARD_SHORTCUT" : "UI_CLICK",
            },
          },
        }),
        { status: 200 },
      );
    },
  });

  const ws = await start(bot);
  // Setup instruction should include long-term memory / profile from AgentRuntime
  assert.match(ws.sent[0].setup.systemInstruction.parts[0].text, /阿辉/);

  await bot.ask("查看我的推特，总结前10条资讯");
  assert.ok(traces.some((line) => line.includes("正在查看当前屏幕")));
  const userTurnText = ws.sent[1].clientContent.turns[0].parts[1].text;
  assert.match(userTurnText, /Google Chrome/);

  // Round 1: tool call with explicit doing/next
  ws.message({
    toolCall: {
      functionCalls: [
        {
          id: "step-1",
          name: "desktop",
          args: {
            doing: "切换到浏览器查看推特",
            next: "向下滚动读取帖子",
            steps: [{ action: "open", text: "chrome" }],
          },
        },
      ],
    },
  });
  ws.message({ serverContent: { turnComplete: true } });
  await flush();
  await new Promise((r) => setTimeout(r, 20));

  assert.ok(traces.includes("正在做：切换到浏览器查看推特"));
  assert.ok(traces.includes("下一步：向下滚动读取帖子"));
  assert.ok(
    traces.some((line) => line.includes("🧠 Decision 2：CONTINUE / UI_CLICK")),
  );
  assert.equal(decisionCalls.length, 1);
  const reply1 =
    ws.sent.at(-1).toolResponse.functionResponses[0].response.output;
  assert.match(reply1, /Decision 2 评估：状态=CONTINUE/);

  // Round 2 & 3: tool call without explicit doing falls back to friendly description,
  // and 2 consecutive STUCK assessments inject anti-stuck guidance.
  for (const [idx, dy] of [
    ["step-2", 600],
    ["step-3", 700],
  ]) {
    ws.message({
      toolCall: {
        functionCalls: [
          {
            id: idx,
            name: "desktop",
            args: { steps: [{ action: "scroll", dy }] },
          },
        ],
      },
    });
    ws.message({ serverContent: { turnComplete: true } });
    await flush();
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(traces.includes("正在做：向下滚动页面"));
  const reply3 =
    ws.sent.at(-1).toolResponse.functionResponses[0].response.output;
  assert.match(reply3, /连续两轮未推进/);

  // Complete the turn and verify memory persistence
  ws.message({
    serverContent: {
      outputTranscription: { text: "已整理好前 10 条推特资讯。" },
      turnComplete: true,
    },
  });
  assert.deepEqual(answers, ["已整理好前 10 条推特资讯。"]);
  assert.deepEqual(errors, []);
  assert.ok(
    agent
      .getHistory()
      .some(
        (m) => m.role === "assistant" && m.content.includes("前 10 条推特资讯"),
      ),
    "completed Gemini Live turn must be recorded in AgentRuntime history",
  );
  assert.ok(
    agent.getMemories().some((m) => m.content.includes("查看我的推特")),
    "completed Gemini Live task must persist episode memory",
  );
});

test("Gemini Live recovers from Unsupported app error instead of disconnecting, and supports drag validation", async (t) => {
  const { validate } = require("../app/commands");
  assert.deepEqual(
    validate([{ action: "drag", x: 500, y: 800, toX: 500, toY: 200 }]),
    [{ action: "drag", x: 500, y: 800, toX: 500, toY: 200 }],
  );
  assert.throws(
    () => validate([{ action: "drag", x: 500, y: 800 }]),
    /Invalid drag target/,
  );

  const traces = [];
  const { bot, errors } = setup(t, "gemini", {
    trace: (line) => traces.push(line),
  });
  const ws = await start(bot);
  await bot.ask("打开手机镜像里的 X App");

  ws.message({
    toolCall: {
      functionCalls: [
        {
          id: "bad-open",
          name: "desktop",
          args: { steps: [{ action: "open", text: "x_app" }] },
        },
      ],
    },
  });
  await flush();

  assert.deepEqual(errors, []);
  assert.equal(
    ws.readyState,
    1,
    "socket must stay open after recoverable validation error",
  );
  assert.ok(traces.some((l) => l.includes("参数修正重试：Unsupported app")));
  const errReply =
    ws.sent.at(-1).toolResponse.functionResponses[0].response.output;
  assert.match(errReply, /iPhone Mirroring/);
  assert.match(errReply, /primary\+3/);
});

test("Gemini restores missing reply spaces only when non-thought visible text matches", async (t) => {
  const { bot, answers } = setup(t, "gemini");
  const ws = await start(bot);

  await bot.ask("What happened?");
  ws.message({
    serverContent: {
      modelTurn: {
        parts: [
          { thought: true, text: "thinking words" },
          { text: "All done" },
        ],
      },
      outputTranscription: { text: "All" },
    },
  });
  ws.message({
    serverContent: {
      outputTranscription: { text: "done" },
      turnComplete: true,
    },
  });
  await flush();
  assert.equal(answers.at(-1), "All done");

  // Mismatched visible text must never rewrite the spoken transcript.
  await bot.ask("Repeat that?");
  ws.message({
    serverContent: {
      modelTurn: { parts: [{ text: "Different text" }] },
      outputTranscription: { text: "All" },
    },
  });
  ws.message({
    serverContent: {
      outputTranscription: { text: "done" },
      turnComplete: true,
    },
  });
  await flush();
  assert.equal(answers.at(-1), "Alldone");

  // Spaces may only be restored at chunk boundaries, not inside a chunk.
  await bot.ask("Check boundary");
  ws.message({
    serverContent: {
      modelTurn: { parts: [{ text: "a b" }] },
      outputTranscription: { text: "ab" },
      turnComplete: true,
    },
  });
  await flush();
  assert.equal(answers.at(-1), "ab");
});
