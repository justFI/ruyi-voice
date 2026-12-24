const test = require("node:test");
const assert = require("node:assert/strict");
const {
  matchScrollCollectRequest,
  extractItemsFromImage,
  summarizeCollectedItems,
  runScrollCollect,
  parseExtractedItems,
} = require("../app/scroll-collect");

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

const SAMPLE_IMG = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/";

test("matchScrollCollectRequest matches Chinese and English scroll-and-summarize requests", () => {
  const cases = [
    ["往下滑，划 100 个视频总结给我这 100 个视频", 100],
    ["帮我浏览 youtube 总结 100 个视频", 100],
    ["滚动屏幕总结看到的 30 条内容", 30],
    ["browse and summarize 50 videos", 50],
    ["往下滑并总结看到的视频", 30],
    ["帮我浏览并总结五十个视频", 50],
    ["总结 20 个视频", 20],
    ["summarize 15 posts", 15],
    ["scroll and summarize 200 videos", 120],
    ["scroll and summarize 2 videos", 5],
  ];

  for (const [input, expectedCount] of cases) {
    const matched = matchScrollCollectRequest(input);
    assert.ok(matched, `Expected match for: ${input}`);
    assert.equal(
      matched.targetCount,
      expectedCount,
      `targetCount for: ${input}`,
    );
    assert.equal(matched.dy, 720);
    assert.equal(matched.topic, input.trim().replace(/\s+/g, " "));
  }
});

test("matchScrollCollectRequest rejects simple scroll and single-screen summary requests", () => {
  const rejected = [
    "",
    null,
    undefined,
    "向下滚动",
    "往下滑",
    "往下滑 10 下",
    "向下滚动 10 次",
    "scroll down",
    "scroll down 8 times",
    "总结这个页面",
    "summarize this page",
    "总结当前屏幕",
    "帮我总结一下这篇文章",
    "帮我总结这 3 条评论",
    "打开 Chrome 浏览器",
  ];

  for (const input of rejected) {
    const matched = matchScrollCollectRequest(input);
    assert.equal(matched, null, `Expected null for: ${String(input)}`);
  }
});

test("parseExtractedItems handles plain JSON, markdown code fences, prose wrappers, and invalid text", () => {
  assert.deepEqual(
    parseExtractedItems('[{"title":"Video A","detail":"10k views"}]'),
    [{ title: "Video A", detail: "10k views" }],
  );

  assert.deepEqual(
    parseExtractedItems(
      'Here are the items:\n```json\n[{"title":"Video B","detail":"Channel X"}]\n```',
    ),
    [{ title: "Video B", detail: "Channel X" }],
  );

  assert.deepEqual(
    parseExtractedItems(
      'Extracted list: [{"title":"Post 1"}, {"title":"Post 2","detail":"today"}] end.',
    ),
    [
      { title: "Post 1", detail: "" },
      { title: "Post 2", detail: "today" },
    ],
  );

  assert.deepEqual(parseExtractedItems("not valid json at all"), []);
  assert.deepEqual(parseExtractedItems(""), []);
});

test("extractItemsFromImage prioritizes DeepSeek and uses Gemini when DeepSeek key is absent", async () => {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (url.includes("api.deepseek.com")) {
      return jsonResponse({
        choices: [
          {
            message: {
              content:
                '```json\n[{"title":"DeepSeek Video","detail":"1.2M views"}]\n```',
            },
          },
        ],
      });
    }
    return jsonResponse({
      candidates: [
        {
          content: {
            parts: [
              {
                text: '[{"title":"Gemini Video","detail":"500k views"}]',
              },
            ],
          },
        },
      ],
    });
  };

  // Priority 1: DeepSeek when both keys present
  const dsRes = await extractItemsFromImage({
    imageDataUrl: SAMPLE_IMG,
    topic: "总结 10 个视频",
    deepSeekKey: "sk-ds-test",
    geminiKey: "AIza-gemini-test",
    fetchImpl: mockFetch,
  });
  assert.equal(dsRes.modelLabel, "DeepSeek (deepseek-flash)");
  assert.deepEqual(dsRes.items, [
    { title: "DeepSeek Video", detail: "1.2M views" },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.deepseek.com/chat/completions");
  assert.equal(calls[0].headers.Authorization, "Bearer sk-ds-test");
  assert.equal(calls[0].body.model, "deepseek-flash");
  assert.deepEqual(calls[0].body.thinking, { type: "disabled" });
  assert.equal(calls[0].body.max_tokens, 1200);
  assert.equal(calls[0].body.messages[1].content[1].type, "image_url");
  assert.equal(calls[0].body.messages[1].content[1].image_url.url, SAMPLE_IMG);

  // Priority 2: Gemini when only geminiKey present
  const gmRes = await extractItemsFromImage({
    imageDataUrl: SAMPLE_IMG,
    topic: "summarize 10 videos",
    geminiKey: "AIza-gemini-test",
    fetchImpl: mockFetch,
  });
  assert.equal(gmRes.modelLabel, "Gemini (gemini-2.5-flash)");
  assert.deepEqual(gmRes.items, [
    { title: "Gemini Video", detail: "500k views" },
  ]);
  assert.equal(calls.length, 2);
  assert.equal(
    calls[1].url,
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=AIza-gemini-test",
  );
  assert.equal(
    calls[1].body.contents[0].parts[1].inlineData.mimeType,
    "image/jpeg",
  );
  assert.equal(
    calls[1].body.contents[0].parts[1].inlineData.data,
    "/9j/4AAQSkZJRgABAQAAAQABAAD/",
  );
});

test("summarizeCollectedItems maps DeepSeek thinkingLevel, supports Gemini, and falls back locally", async () => {
  const sampleItems = [
    { title: "AI Agents in 2026", detail: "Tech Channel" },
    { title: "Building Fast Apps", detail: "Dev Talks" },
  ];
  const recordedBodies = [];
  const dsFetch = async (_url, init) => {
    recordedBodies.push(JSON.parse(init.body));
    return jsonResponse({
      choices: [{ message: { content: "1. 总体概览：共2条科技视频。" } }],
    });
  };

  // thinkingLevel = "off"
  const offRes = await summarizeCollectedItems({
    items: sampleItems,
    topic: "总结视频",
    targetCount: 10,
    deepSeekKey: "sk-ds-test",
    thinkingLevel: "off",
    fetchImpl: dsFetch,
  });
  assert.match(offRes.modelLabel, /^DeepSeek \(deepseek-flash · /);
  assert.equal(offRes.summary, "1. 总体概览：共2条科技视频。");
  assert.deepEqual(recordedBodies[0].thinking, { type: "disabled" });
  assert.equal(recordedBodies[0].reasoning_effort, undefined);

  // thinkingLevel = "medium" (default)
  await summarizeCollectedItems({
    items: sampleItems,
    topic: "总结视频",
    targetCount: 10,
    deepSeekKey: "sk-ds-test",
    fetchImpl: dsFetch,
  });
  assert.deepEqual(recordedBodies[1].thinking, { type: "enabled" });
  assert.equal(recordedBodies[1].reasoning_effort, "low");

  // thinkingLevel = "high"
  await summarizeCollectedItems({
    items: sampleItems,
    topic: "总结视频",
    targetCount: 10,
    deepSeekKey: "sk-ds-test",
    thinkingLevel: "high",
    fetchImpl: dsFetch,
  });
  assert.deepEqual(recordedBodies[2].thinking, { type: "enabled" });
  assert.equal(recordedBodies[2].reasoning_effort, "high");

  // Gemini fallback when only geminiKey is provided
  const gmFetch = async (url) => {
    assert.match(url, /gemini-2\.5-flash:generateContent\?key=AIza-test/);
    return jsonResponse({
      candidates: [
        { content: { parts: [{ text: "Gemini 总结：共 2 条内容。" }] } },
      ],
    });
  };
  const gmRes = await summarizeCollectedItems({
    items: sampleItems,
    topic: "总结视频",
    targetCount: 10,
    geminiKey: "AIza-test",
    fetchImpl: gmFetch,
  });
  assert.equal(gmRes.modelLabel, "Gemini");
  assert.equal(gmRes.summary, "Gemini 总结：共 2 条内容。");

  // Local fallback when both keys missing
  const localRes = await summarizeCollectedItems({
    items: sampleItems,
    topic: "总结视频",
    targetCount: 10,
  });
  assert.equal(localRes.modelLabel, "Local");
  assert.match(localRes.summary, /AI Agents in 2026/);
  assert.match(localRes.summary, /Building Fast Apps/);

  // Local fallback when API fails
  const failFetch = async () => jsonResponse({ error: "boom" }, 500);
  const failRes = await summarizeCollectedItems({
    items: sampleItems,
    topic: "总结视频",
    targetCount: 10,
    deepSeekKey: "sk-ds-test",
    fetchImpl: failFetch,
  });
  assert.equal(failRes.modelLabel, "Local");
  assert.match(failRes.summary, /AI Agents in 2026/);
});

test("runScrollCollect deduplicates across screens, stops at targetCount, and emits progress logs", async () => {
  const screenItems = [
    [
      { title: "Video One!", detail: "Ch A" },
      { title: "Video Two", detail: "Ch B" },
      { title: "Video Three", detail: "" },
    ],
    [
      { title: "video one", detail: "Ch A" }, // duplicate ignoring case/punctuation
      { title: "Video Three", detail: "Ch C" }, // duplicate, enriches empty detail
      { title: "Video Four", detail: "Ch D" },
      { title: "Video Five", detail: "Ch E" },
    ],
    [{ title: "Video Six", detail: "Should not be reached" }],
  ];

  let frameIdx = 0;
  const scrollCalls = [];
  const delayCalls = [];
  const traces = [];
  const statuses = [];
  const bubbles = [];

  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const isVision = Array.isArray(body.messages?.[1]?.content);
    if (isVision) {
      const items = screenItems[frameIdx - 1] || [];
      return jsonResponse({
        choices: [{ message: { content: JSON.stringify(items) } }],
      });
    }
    return jsonResponse({
      choices: [{ message: { content: "结构化总结：共收集 5 条视频内容。" } }],
    });
  };

  const result = await runScrollCollect({
    targetCount: 5,
    topic: "总结 5 个视频",
    deepSeekKey: "sk-ds-test",
    thinkingLevel: "medium",
    frame: async () => {
      frameIdx++;
      return SAMPLE_IMG;
    },
    scroll: async (dy) => {
      scrollCalls.push(dy);
    },
    delay: async (ms) => {
      delayCalls.push(ms);
    },
    status: (msg) => statuses.push(msg),
    trace: (msg) => traces.push(msg),
    bubble: (msg) => bubbles.push(msg),
    fetchImpl: mockFetch,
  });

  assert.equal(result.count, 5);
  assert.equal(result.screens, 2);
  assert.equal(result.items.length, 5);
  assert.equal(result.items[2].detail, "Ch C");
  assert.equal(result.summary, "结构化总结：共收集 5 条视频内容。");
  assert.deepEqual(scrollCalls, [720]);
  assert.deepEqual(delayCalls, [650]);

  assert.ok(traces.includes("🤖 视觉提取模型：DeepSeek (deepseek-flash)"));
  assert.ok(traces.includes("📜 第 1 屏 · 新增 3 条 · 累计 3 / 5 条"));
  assert.ok(traces.includes("📜 第 2 屏 · 新增 2 条 · 累计 5 / 5 条"));
  assert.ok(
    traces.some((t) =>
      t.startsWith("🤖 总结模型：DeepSeek (deepseek-flash · "),
    ),
  );
  assert.deepEqual(bubbles, [
    "📜 第 1 屏 · 新增 3 条 · 累计 3 / 5 条",
    "📜 第 2 屏 · 新增 2 条 · 累计 5 / 5 条",
  ]);
  assert.ok(statuses.includes("📜 第 1 屏 · 新增 3 条 · 累计 3 / 5 条"));
  assert.ok(statuses.includes("📜 第 2 屏 · 新增 2 条 · 累计 5 / 5 条"));
});

test("runScrollCollect stops early after 2 consecutive stale screens (bottom reached)", async () => {
  const screenItems = [
    [
      { title: "Item 1", detail: "" },
      { title: "Item 2", detail: "" },
    ],
    [
      { title: "Item 1", detail: "" },
      { title: "Item 2", detail: "" },
    ],
    [{ title: "Item 2", detail: "" }],
    [{ title: "Item 3", detail: "Should never be reached" }],
  ];

  let frameIdx = 0;
  const scrollCalls = [];

  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (Array.isArray(body.messages?.[1]?.content)) {
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify(screenItems[frameIdx - 1] || []),
            },
          },
        ],
      });
    }
    return jsonResponse({
      choices: [{ message: { content: "已到底部，总结 2 条内容。" } }],
    });
  };

  const result = await runScrollCollect({
    targetCount: 30,
    topic: "滚动总结 30 条内容",
    deepSeekKey: "sk-ds-test",
    frame: async () => {
      frameIdx++;
      return SAMPLE_IMG;
    },
    scroll: async (dy) => scrollCalls.push(dy),
    delay: async () => {},
    fetchImpl: mockFetch,
  });

  assert.equal(result.screens, 3);
  assert.equal(result.count, 2);
  assert.equal(scrollCalls.length, 2);
  assert.equal(result.summary, "已到底部，总结 2 条内容。");
});

test("runScrollCollect gracefully summarizes partial items when cancelled mid-scroll", async () => {
  const screenItems = [
    [
      { title: "Partial A", detail: "desc A" },
      { title: "Partial B", detail: "desc B" },
    ],
    [{ title: "Partial C", detail: "desc C" }],
  ];

  let frameIdx = 0;
  let cancelled = false;
  let summaryCalled = false;

  const mockFetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    if (Array.isArray(body.messages?.[1]?.content)) {
      return jsonResponse({
        choices: [
          {
            message: {
              content: JSON.stringify(screenItems[frameIdx - 1] || []),
            },
          },
        ],
      });
    }
    summaryCalled = true;
    return jsonResponse({
      choices: [
        { message: { content: "部分收集总结：包含 Partial A 与 Partial B。" } },
      ],
    });
  };

  const result = await runScrollCollect({
    targetCount: 50,
    topic: "总结 50 个视频",
    deepSeekKey: "sk-ds-test",
    frame: async () => {
      frameIdx++;
      return SAMPLE_IMG;
    },
    scroll: async () => {
      cancelled = true;
    },
    delay: async () => {},
    isCancelled: () => cancelled,
    fetchImpl: mockFetch,
  });

  assert.equal(result.screens, 1);
  assert.equal(result.count, 2);
  assert.equal(summaryCalled, true);
  assert.equal(result.summary, "部分收集总结：包含 Partial A 与 Partial B。");
});
