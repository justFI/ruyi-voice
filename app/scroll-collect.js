const DEEPSEEK_ENDPOINT = "https://api.deepseek.com/chat/completions";
const DEEPSEEK_MODEL = "deepseek-flash";
const GEMINI_ENDPOINT_BASE =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";

const DEFAULT_TARGET_COUNT = 30;
const MIN_TARGET_COUNT = 5;
const MAX_TARGET_COUNT = 120;
const DEFAULT_SCROLL_DY = 720;
const DEFAULT_SCROLL_DELAY_MS = 650;

const SCROLL_BROWSE_CUE =
  /(?:往下滑|向下滑|往下划|向下划|往上滑|滑动|滚动|滚屏|翻页|翻看|刷一?刷|刷.*?(?:视频|帖子|内容|动态|评论|首页|推荐)|浏览|逛一?逛|多看几屏|一路往下|一直往下|\b(?:scroll(?:ing)?|browse|browsing|swipe|flip\s+through|skim\s+through)\b)/i;

const MULTI_ITEM_CUE =
  /(?:(?:多个|很多|好多|一批|一堆|所有|全部|列表里?的|看到的所有|一路看到的|这些|每一?个|前\s*\d+|至少\s*\d+)\s*(?:视频|帖子|内容|条|篇文章|文章|动态|评论|消息|新闻|商品|笔记|推文|项目|结果|条目|曲目|歌)|(?:视频列表|内容列表|信息流|推荐流|首页推荐)|\b(?:multiple|many|all|list\s+of|several|feed\s+of)\s+(?:videos?|posts?|items?|articles?|tweets?|comments?|messages?|entries?|results?|reels?|shorts?)\b)/i;

const SUMMARIZE_COLLECT_CUE =
  /(?:总结|汇总|归纳|整理|提炼|概括|盘点|收集|采集|统计|列出来|列一下|梳理|报告|简报|\b(?:summariz(?:e|ing|ation)|summary|collect(?:ing)?|gather(?:ing)?|compil(?:e|ing)|digest|roundup|recap|list\s+all|extract)\b)/i;

const ITEM_UNIT_PATTERN =
  "(?:个|条|篇|部|项|则|份|首|支|段|位|家|款|种|videos?|posts?|items?|entries?|articles?|clips?|shorts?|reels?|tweets?|comments?|messages?|results?|notes?|products?|tracks?|songs?)";

const SCROLL_REPEAT_UNIT_PATTERN =
  /^(?:次|下|秒|分钟|小时|px|像素|像素点|times?|seconds?|mins?|minutes?|pixels?)\b/i;

function defaultDelay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function parseChineseSmallNumber(text) {
  const map = {
    零: 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
  };
  if (text === "一百" || text === "百") return 100;
  const hundredMatch = text.match(
    /^([一二两三四五六七八九])百(?:([一二两三四五六七八九])十)?([一二两三四五六七八九])?$/,
  );
  if (hundredMatch) {
    const h = map[hundredMatch[1]] || 0;
    const t = hundredMatch[2] ? map[hundredMatch[2]] || 0 : 0;
    const o = hundredMatch[3] ? map[hundredMatch[3]] || 0 : 0;
    return h * 100 + t * 10 + o;
  }
  const tenMatch = text.match(
    /^([一二两三四五六七八九])?十([一二两三四五六七八九])?$/,
  );
  if (tenMatch) {
    const t = tenMatch[1] ? map[tenMatch[1]] : 1;
    const o = tenMatch[2] ? map[tenMatch[2]] : 0;
    return t * 10 + o;
  }
  if (Object.hasOwn(map, text)) return map[text];
  return null;
}

function extractExplicitCount(text) {
  // Prefer explicit number followed by an item unit (e.g. "100 个视频", "30 条内容", "50 videos").
  const itemUnitRegex = new RegExp(`(\\d+)\\s*${ITEM_UNIT_PATTERN}`, "i");
  const itemMatch = text.match(itemUnitRegex);
  if (itemMatch) {
    return { count: Number(itemMatch[1]), hasItemUnit: true };
  }

  // Chinese numeral + item unit (e.g. "五十个视频", "三十条内容", "一百个视频").
  const cnItemRegex = new RegExp(
    `([一二两三四五六七八九十百]+)\\s*${ITEM_UNIT_PATTERN}`,
    "i",
  );
  const cnMatch = text.match(cnItemRegex);
  if (cnMatch) {
    const val = parseChineseSmallNumber(cnMatch[1]);
    if (val != null) return { count: val, hasItemUnit: true };
  }

  // Fallback: number after summarize/collect/top/前, excluding scroll-repetition units (e.g. "10 次", "500px").
  const genericRegex =
    /(?:总结|汇总|归纳|整理|收集|采集|盘点|前|top|summarize|collect|gather|recap|list)\s*(?:这|看到的|大概|约|共|一共|至少)?\s*(\d+)\s*([^\s\d，,。！？!?;；：:]*)/i;
  const genericMatch = text.match(genericRegex);
  if (genericMatch) {
    const trailing = genericMatch[2] || "";
    if (!SCROLL_REPEAT_UNIT_PATTERN.test(trailing)) {
      return { count: Number(genericMatch[1]), hasItemUnit: false };
    }
  }

  return { count: null, hasItemUnit: false };
}

/**
 * Detects natural Chinese/English requests asking to scroll/browse and collect/summarize
 * multiple items on screen.
 *
 * Returns `{ targetCount, topic, dy }` or `null` if not matched.
 */
function matchScrollCollectRequest(input) {
  if (typeof input !== "string") return null;
  const topic = input.trim().replace(/\s+/g, " ");
  if (!topic) return null;

  const hasScrollBrowse = SCROLL_BROWSE_CUE.test(topic);
  const hasMultiItem = MULTI_ITEM_CUE.test(topic);
  const hasSummarizeCollect = SUMMARIZE_COLLECT_CUE.test(topic);
  const { count: explicitCount, hasItemUnit } = extractExplicitCount(topic);

  const hasBothCues = hasSummarizeCollect && (hasScrollBrowse || hasMultiItem);
  const hasCountWithAction =
    explicitCount != null &&
    explicitCount >= MIN_TARGET_COUNT &&
    (hasSummarizeCollect || (hasScrollBrowse && hasItemUnit));

  if (!hasBothCues && !hasCountWithAction) return null;

  const targetCount =
    explicitCount != null && Number.isFinite(explicitCount)
      ? clamp(Math.round(explicitCount), MIN_TARGET_COUNT, MAX_TARGET_COUNT)
      : DEFAULT_TARGET_COUNT;

  return {
    targetCount,
    topic,
    dy: DEFAULT_SCROLL_DY,
  };
}

function normalizeImageDataUrl(imageDataUrl) {
  if (typeof imageDataUrl !== "string") {
    return { dataUrl: "", mimeType: "image/jpeg", base64: "" };
  }
  const trimmed = imageDataUrl.trim();
  if (!trimmed) return { dataUrl: "", mimeType: "image/jpeg", base64: "" };
  const match = trimmed.match(/^data:([^;]+);base64,(.+)$/s);
  if (match) {
    return {
      dataUrl: trimmed,
      mimeType: match[1] || "image/jpeg",
      base64: match[2].trim(),
    };
  }
  return {
    dataUrl: `data:image/jpeg;base64,${trimmed}`,
    mimeType: "image/jpeg",
    base64: trimmed,
  };
}

function normalizeExtractedArray(parsed) {
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray(parsed.items)
      ? parsed.items
      : null;
  if (!arr) return [];

  const result = [];
  for (const entry of arr) {
    if (typeof entry === "string") {
      const title = entry.trim();
      if (title) result.push({ title, detail: "" });
      continue;
    }
    if (!entry || typeof entry !== "object") continue;
    const rawTitle =
      entry.title ?? entry.name ?? entry.headline ?? entry.text ?? "";
    const title = typeof rawTitle === "string" ? rawTitle.trim() : "";
    if (!title) continue;
    const rawDetail =
      entry.detail ??
      entry.description ??
      entry.subtitle ??
      entry.meta ??
      entry.author ??
      "";
    const detail = typeof rawDetail === "string" ? rawDetail.trim() : "";
    result.push({ title, detail });
  }
  return result;
}

function parseExtractedItems(rawText) {
  if (typeof rawText !== "string") return [];
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  const candidates = [];

  // 1. Direct text
  candidates.push(trimmed);

  // 2. Markdown fenced code blocks (```json ... ``` or ``` ... ```)
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let fenceMatch;
  while ((fenceMatch = fenceRegex.exec(trimmed)) !== null) {
    if (fenceMatch[1]?.trim()) candidates.push(fenceMatch[1].trim());
  }

  // 3. Substring between first '[' and last ']'
  const firstBracket = trimmed.indexOf("[");
  const lastBracket = trimmed.lastIndexOf("]");
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    candidates.push(trimmed.slice(firstBracket, lastBracket + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const items = normalizeExtractedArray(parsed);
      if (items.length || Array.isArray(parsed)) return items;
    } catch {
      // Try next candidate
    }
  }
  return [];
}

function extractGeminiText(data) {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .filter(
      (part) =>
        typeof part?.text === "string" &&
        (part.thought === undefined || part.thought === false),
    )
    .map((part) => part.text)
    .join("")
    .trim();
}

function buildExtractionPrompt(topic) {
  const topicHint = topic ? `用户任务：「${topic}」\n` : "";
  return (
    topicHint +
    "请仔细查看这张屏幕截图，提取当前可见列表中的所有内容条目（如视频标题、帖子、文章、动态、评论、搜索结果或信息流卡片），按从上到下、从左到右的顺序输出。\n" +
    "忽略浏览器顶部栏、侧边导航按钮、纯装饰元素和重复图标。\n" +
    '只输出一个合法的 JSON 数组，格式为：[{"title": "条目标题", "detail": "作者/频道/摘要/播放量或补充信息，没有则为空字符串"}]。\n' +
    "不要输出任何多余解释文字；若当前屏幕没有可见内容条目，输出 []。"
  );
}

/**
 * Calls a fast vision model to extract visible list items from a screenshot.
 * Priority 1: DeepSeek (`deepseek-flash`), Priority 2: Gemini (`gemini-2.5-flash`).
 */
async function extractItemsFromImage({
  imageDataUrl,
  topic = "",
  deepSeekKey = "",
  geminiKey = "",
  fetchImpl = fetch,
} = {}) {
  const { dataUrl, mimeType, base64 } = normalizeImageDataUrl(imageDataUrl);
  const dsKey = typeof deepSeekKey === "string" ? deepSeekKey.trim() : "";
  const gmKey = typeof geminiKey === "string" ? geminiKey.trim() : "";

  if (!dataUrl || (!dsKey && !gmKey)) {
    return { items: [], modelLabel: "None" };
  }

  const prompt = buildExtractionPrompt(topic);

  if (dsKey) {
    const modelLabel = `DeepSeek (${DEEPSEEK_MODEL})`;
    try {
      const res = await fetchImpl(DEEPSEEK_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + dsKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: DEEPSEEK_MODEL,
          thinking: { type: "disabled" },
          max_tokens: 1200,
          messages: [
            {
              role: "system",
              content:
                "你是精准的屏幕列表信息提取器。只输出合法 JSON 数组，不要输出解释文本。",
            },
            {
              role: "user",
              content: [
                { type: "text", text: prompt },
                { type: "image_url", image_url: { url: dataUrl } },
              ],
            },
          ],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const rawText = data?.choices?.[0]?.message?.content || "";
        return {
          items: parseExtractedItems(rawText),
          modelLabel,
        };
      }
      if (!gmKey) return { items: [], modelLabel };
    } catch {
      if (!gmKey) return { items: [], modelLabel };
    }
  }

  if (gmKey) {
    const modelLabel = "Gemini (gemini-2.5-flash)";
    try {
      const url = `${GEMINI_ENDPOINT_BASE}?key=${encodeURIComponent(gmKey)}`;
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [
                { text: prompt },
                { inlineData: { mimeType, data: base64 } },
              ],
            },
          ],
          generationConfig: {
            maxOutputTokens: 1200,
            temperature: 0.1,
          },
        }),
      });
      if (!res.ok) return { items: [], modelLabel };
      const data = await res.json();
      const rawText = extractGeminiText(data);
      return {
        items: parseExtractedItems(rawText),
        modelLabel,
      };
    } catch {
      return { items: [], modelLabel };
    }
  }

  return { items: [], modelLabel: "None" };
}

function resolveThinkingConfig(thinkingLevel) {
  const level =
    typeof thinkingLevel === "string"
      ? thinkingLevel.trim().toLowerCase()
      : "medium";
  if (level === "off") {
    return {
      params: { thinking: { type: "disabled" } },
      label: "关闭思考",
    };
  }
  if (level === "high") {
    return {
      params: { thinking: { type: "enabled" }, reasoning_effort: "high" },
      label: "深度思考",
    };
  }
  return {
    params: { thinking: { type: "enabled" }, reasoning_effort: "low" },
    label: "标准思考",
  };
}

function formatLocalFallbackSummary(items, targetCount) {
  const limited = items.slice(0, MAX_TARGET_COUNT);
  if (!limited.length) {
    return "未能从当前屏幕提取到可总结的内容条目，请确认目标列表已在屏幕中可见后再试。";
  }
  const header = `已为你收集共 ${limited.length} 条内容${targetCount ? `（目标 ${targetCount} 条）` : ""}，以下是整理清单：`;
  const lines = limited.map((item, idx) => {
    const title = String(item?.title || "").trim();
    const detail = String(item?.detail || "").trim();
    return detail
      ? `- ${idx + 1}. ${title}（${detail}）`
      : `- ${idx + 1}. ${title}`;
  });
  return `${header}\n\n${lines.join("\n")}`;
}

function buildSummaryPrompts({ items, topic, targetCount }) {
  const limited = items.slice(0, MAX_TARGET_COUNT);
  const numberedList = limited
    .map((item, idx) => {
      const title = String(item?.title || "")
        .trim()
        .slice(0, 140);
      const detail = String(item?.detail || "")
        .trim()
        .slice(0, 140);
      return detail
        ? `${idx + 1}. ${title} — ${detail}`
        : `${idx + 1}. ${title}`;
    })
    .join("\n");

  const systemPrompt =
    "你是桌面浏览总结助手。用户已经通过滚屏自动收集了以下屏幕条目清单，请你直接基于这些条目给出清晰、结构化的中文总结。\n" +
    "绝对不要拒绝回答，不要说无法访问网页或无法浏览屏幕；哪怕收集数量少于目标数量，也请如实说明实际收集条数并高质量完成总结。";

  const userPrompt =
    `用户原始需求：${topic || "总结屏幕上的多条内容"}\n` +
    `实际收集条数：${limited.length} 条${targetCount ? `（目标 ${targetCount} 条）` : ""}\n\n` +
    `已收集条目清单：\n${numberedList}\n\n` +
    "请按以下结构输出中文总结：\n" +
    "1. 总体概览（概括本次收集到的主要方向与主题分布）\n" +
    "2. 分类亮点（按主题/类别分组提炼代表性内容与看点）\n" +
    "3. 核心结论（提炼 3～5 条最值得关注的要点）";

  return { systemPrompt, userPrompt };
}

/**
 * Summarizes collected items into a structured Chinese summary.
 * Priority 1: DeepSeek (`deepseek-flash`), Priority 2: Gemini, Fallback: local bulleted list.
 */
async function summarizeCollectedItems({
  items = [],
  topic = "",
  targetCount = DEFAULT_TARGET_COUNT,
  deepSeekKey = "",
  geminiKey = "",
  thinkingLevel = "medium",
  fetchImpl = fetch,
} = {}) {
  const validItems = Array.isArray(items)
    ? items
        .filter(
          (item) => item && typeof item.title === "string" && item.title.trim(),
        )
        .slice(0, MAX_TARGET_COUNT)
    : [];

  if (!validItems.length) {
    return {
      summary: formatLocalFallbackSummary([], targetCount),
      modelLabel: "Local",
    };
  }

  const dsKey = typeof deepSeekKey === "string" ? deepSeekKey.trim() : "";
  const gmKey = typeof geminiKey === "string" ? geminiKey.trim() : "";
  const { systemPrompt, userPrompt } = buildSummaryPrompts({
    items: validItems,
    topic,
    targetCount,
  });

  if (dsKey) {
    const { params: thinkingParams, label: thinkingLabel } =
      resolveThinkingConfig(thinkingLevel);
    const modelLabel = `DeepSeek (${DEEPSEEK_MODEL} · ${thinkingLabel})`;
    try {
      const res = await fetchImpl(DEEPSEEK_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + dsKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: DEEPSEEK_MODEL,
          ...thinkingParams,
          max_tokens: 2000,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content;
        if (typeof text === "string" && text.trim()) {
          return {
            summary: text.trim(),
            modelLabel,
          };
        }
      }
    } catch {
      // Fall through to Gemini or local fallback
    }
  }

  if (gmKey) {
    try {
      const url = `${GEMINI_ENDPOINT_BASE}?key=${encodeURIComponent(gmKey)}`;
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            {
              role: "user",
              parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }],
            },
          ],
          generationConfig: {
            maxOutputTokens: 2000,
          },
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const text = extractGeminiText(data);
        if (text) {
          return {
            summary: text,
            modelLabel: "Gemini",
          };
        }
      }
    } catch {
      // Fall through to local fallback
    }
  }

  return {
    summary: formatLocalFallbackSummary(validItems, targetCount),
    modelLabel: "Local",
  };
}

function normalizeTitleKey(title) {
  const cleaned = String(title || "")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
  return (
    cleaned ||
    String(title || "")
      .trim()
      .toLowerCase()
  );
}

/**
 * Scrolls through screens, extracts & deduplicates items, reports live progress,
 * and produces a structured summary of everything collected.
 */
async function runScrollCollect({
  targetCount = DEFAULT_TARGET_COUNT,
  topic = "",
  dy = DEFAULT_SCROLL_DY,
  frame,
  scroll,
  delay = defaultDelay,
  isCancelled = () => false,
  deepSeekKey = "",
  geminiKey = "",
  thinkingLevel = "medium",
  status,
  trace,
  bubble,
  fetchImpl = fetch,
} = {}) {
  if (typeof frame !== "function") {
    throw new TypeError("runScrollCollect requires a frame() function.");
  }
  if (typeof scroll !== "function") {
    throw new TypeError("runScrollCollect requires a scroll(dy) function.");
  }

  const goalCount = clamp(
    Math.round(Number(targetCount) || DEFAULT_TARGET_COUNT),
    1,
    MAX_TARGET_COUNT,
  );
  const maxScreens = Math.min(28, Math.max(4, Math.ceil(goalCount / 4) + 4));

  const collected = new Map();
  let screens = 0;
  let staleScreens = 0;
  let cancelled = false;
  let visionModelLabel = "";

  for (let i = 0; i < maxScreens; i++) {
    if (isCancelled()) {
      cancelled = true;
      break;
    }

    const imageDataUrl = await frame();
    if (isCancelled()) {
      cancelled = true;
      break;
    }

    screens++;
    const extracted = await extractItemsFromImage({
      imageDataUrl,
      topic,
      deepSeekKey,
      geminiKey,
      fetchImpl,
    });

    if (screens === 1) {
      visionModelLabel = extracted.modelLabel;
      trace?.(`🤖 视觉提取模型：${extracted.modelLabel}`);
    }

    let added = 0;
    for (const item of extracted.items) {
      const key = normalizeTitleKey(item.title);
      if (!key) continue;
      const existing = collected.get(key);
      if (!existing) {
        collected.set(key, {
          title: item.title,
          detail: item.detail || "",
        });
        added++;
      } else if (!existing.detail && item.detail) {
        existing.detail = item.detail;
      }
    }

    const progress = `📜 第 ${screens} 屏 · 新增 ${added} 条 · 累计 ${collected.size} / ${goalCount} 条`;
    trace?.(progress);
    status?.(progress);
    bubble?.(progress);

    if (isCancelled()) {
      cancelled = true;
      break;
    }

    if (collected.size >= goalCount) {
      break;
    }

    if (added === 0) {
      staleScreens++;
      if (staleScreens >= 2) {
        trace?.("已连续 2 屏无新增内容，判定到达底部。");
        break;
      }
    } else {
      staleScreens = 0;
    }

    if (i + 1 >= maxScreens) {
      break;
    }

    if (isCancelled()) {
      cancelled = true;
      break;
    }

    await scroll(dy);

    if (isCancelled()) {
      cancelled = true;
      break;
    }

    await delay(DEFAULT_SCROLL_DELAY_MS);
  }

  const items = [...collected.values()];
  if (cancelled && items.length === 0) {
    return {
      count: 0,
      screens,
      summary: "",
      items: [],
      cancelled: true,
      visionModelLabel,
      modelLabel: "None",
    };
  }

  if (cancelled && items.length > 0) {
    trace?.(`已停止滚动，正在基于已收集的 ${items.length} 条内容生成总结…`);
  }

  const summarizingMsg = `正在总结已收集的 ${items.length} 条内容…`;
  status?.(summarizingMsg);

  const { summary, modelLabel } = await summarizeCollectedItems({
    items,
    topic,
    targetCount: goalCount,
    deepSeekKey,
    geminiKey,
    thinkingLevel,
    fetchImpl,
  });

  trace?.(`🤖 总结模型：${modelLabel}`);

  return {
    count: collected.size,
    screens,
    summary,
    items,
    cancelled,
    visionModelLabel,
    modelLabel,
  };
}

module.exports = {
  matchScrollCollectRequest,
  extractItemsFromImage,
  summarizeCollectedItems,
  runScrollCollect,
  parseExtractedItems,
  normalizeTitleKey,
};
