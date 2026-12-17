const crypto = require("node:crypto");

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "am",
  "to",
  "of",
  "in",
  "on",
  "at",
  "for",
  "with",
  "and",
  "or",
  "but",
  "it",
  "this",
  "that",
  "you",
  "your",
  "me",
  "my",
  "we",
  "our",
  "they",
  "do",
  "does",
  "did",
  "have",
  "has",
  "had",
  "can",
  "could",
  "will",
  "would",
  "about",
  "what",
  "when",
  "where",
  "who",
  "how",
  "的",
  "了",
  "吗",
  "呢",
  "吧",
  "啊",
  "呀",
  "哦",
  "嗯",
  "是",
  "在",
  "有",
  "和",
  "就",
  "都",
  "也",
  "很",
  "我",
  "你",
  "他",
  "她",
  "它",
  "们",
  "这",
  "那",
  "一下",
  "一个",
  "什么",
  "怎么",
]);

function tokenize(text = "") {
  if (typeof text !== "string") return [];
  const lower = text.toLowerCase();
  const tokens = new Set();

  // English / alphanumeric tokens (including hyphenated/underscored project names)
  for (const m of lower.matchAll(/[a-z0-9][a-z0-9._-]{1,}/g)) {
    const word = m[0].replace(/^[._-]+|[._-]+$/g, "");
    if (word.length >= 2 && !STOPWORDS.has(word)) tokens.add(word);
  }

  // Chinese segments -> unigrams (if rare/single) & bigrams/trigrams
  for (const m of lower.matchAll(/[\u4e00-\u9fff]+/g)) {
    const seg = m[0];
    if (seg.length === 1) {
      if (!STOPWORDS.has(seg)) tokens.add(seg);
      continue;
    }
    if (seg.length <= 4 && !STOPWORDS.has(seg)) {
      tokens.add(seg);
    }
    for (let i = 0; i < seg.length - 1; i++) {
      const bi = seg.slice(i, i + 2);
      if (!STOPWORDS.has(bi)) tokens.add(bi);
    }
    for (let i = 0; i < seg.length - 2; i++) {
      const tri = seg.slice(i, i + 3);
      if (tri.length === 3) tokens.add(tri);
    }
  }

  return [...tokens];
}

function cleanClause(raw = "") {
  return raw
    .trim()
    .replace(/^[：:，,、\s]+/, "")
    .replace(/[。！？!?，,；;、\s]+$/, "")
    .trim();
}

function normalizeSubject(prefix, value = "") {
  const base = cleanClause(value)
    .toLowerCase()
    .replace(/[\s，,。！？!?;；:："'“”‘’()（）]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
  return base ? `${prefix}:${base}` : prefix;
}

function makeMemory({
  type,
  subject,
  content,
  importance = 0.65,
  confidence = 0.85,
  source = "user_stated",
  now = Date.now(),
  expiresAt = null,
  isCorrection = false,
  polarity = "positive",
}) {
  const clean = cleanClause(content);
  if (!clean || clean.length < 2) return null;
  return {
    id: "mem_" + crypto.randomUUID().slice(0, 12),
    type,
    subject: subject || normalizeSubject(type, clean),
    content: clean,
    importance,
    confidence,
    source,
    createdAt: now,
    lastUsedAt: now,
    expiresAt,
    isCorrection,
    polarity,
    keywords: tokenize(clean + " " + (subject || "")),
  };
}

function splitClauses(text) {
  return text
    .split(/[。！？!?\n；;]+/)
    .flatMap((part) => {
      // Split comma-separated clauses only when they look like separate self-statements
      if (
        /[，,]/.test(part) &&
        /(?:我|我的|叫我|记住|其实|对了|i |my )/i.test(part)
      ) {
        return part.split(/[，,]+/);
      }
      return [part];
    })
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Extracts structured long-term memories, forget queries, and open follow-ups from a turn.
 */
function extractFromTurn({
  userText = "",
  assistantText = "",
  intent = "chat",
  toolUsed = false,
  now = Date.now(),
} = {}) {
  const memories = [];
  const forgetQueries = [];
  const followups = [];
  const resolvedFollowupQueries = [];

  const text = typeof userText === "string" ? userText.trim() : "";
  if (!text) {
    return { memories, forgetQueries, followups, resolvedFollowupQueries };
  }

  // Never extract from raw base64/image placeholders
  if (/^data:image\//i.test(text) || text === "Previous spoken request") {
    return { memories, forgetQueries, followups, resolvedFollowupQueries };
  }

  // 1. Explicit forget commands
  const forgetMatch =
    /(?:忘掉|忘记|删除|清除)(?:我)?(?:关于)?(.{1,60}?)(?:的记忆|这件事|这个)?$/u.exec(
      text,
    ) ||
    /\b(?:forget (?:about |that )?|delete (?:my )?memory (?:about |of )?)(.{1,60})$/i.exec(
      text,
    );
  if (forgetMatch) {
    const target = cleanClause(forgetMatch[1]);
    if (target) forgetQueries.push(target);
    return { memories, forgetQueries, followups, resolvedFollowupQueries };
  }

  // Ignore pure questions when extracting facts/preferences (unless explicit remember)
  const isPureQuestion =
    /[？?]$/.test(text) &&
    !/(?:记住|别忘了|remember)/i.test(text) &&
    !/^(?:我叫|我的名字|我喜欢|我不喜欢|我讨厌|我最近|我正在|我住在|我在.+工作)/.test(
      text,
    );

  const clauses = splitClauses(text);
  const overallCorrection =
    /^(?:其实|不对|不是|更正|改一下|我现在改|actually|correction|no,?\s*i )/i.test(
      text,
    );

  for (const clause of clauses) {
    const isCorrection =
      overallCorrection ||
      /^(?:其实|不对|现在改|不再|已经不|改成了|换成|actually|not anymore|i switched to)/i.test(
        clause,
      );

    // Explicit remember
    const remCn =
      /(?:帮我|请)?(?:记住|记下来|别忘了)(?:一下)?[：:，,\s]*(.+)/.exec(clause);
    const remEn =
      /\b(?:please )?(?:remember|don'?t forget) (?:that )?(.+)/i.exec(clause);
    if (remCn || remEn) {
      const body = cleanClause((remCn || remEn)[1]);
      if (body && body.length >= 2) {
        const mem = makeMemory({
          type: "fact",
          subject: normalizeSubject("remember", body),
          content: body,
          importance: 0.95,
          confidence: 0.96,
          source: "explicit_remember",
          now,
          isCorrection,
        });
        if (mem) memories.push(mem);
      }
      continue;
    }

    // Follow-up / unfinished topic detection (P2 minimal)
    const followupCn =
      /(?:待会儿|回头|明天再|下次再|等下再|晚点再|之后再|先放着|还没(?:做完|决定|搞定|想好|看完|聊完))(.{0,80})/.exec(
        clause,
      );
    const followupEn =
      /\b(?:later|tomorrow|next time|haven'?t decided|still need to|let'?s revisit|follow up on)\b(.{0,80})/i.exec(
        clause,
      );
    if (followupCn || followupEn) {
      const full = cleanClause(clause);
      if (full.length >= 4) {
        followups.push({
          id: "fu_" + crypto.randomUUID().slice(0, 10),
          topic:
            cleanClause((followupCn || followupEn)[1]) || full.slice(0, 32),
          content: full,
          keywords: tokenize(full),
          createdAt: now,
          lastMentionedAt: 0,
          expiresAt: now + 7 * 24 * 60 * 60 * 1000,
          resolved: false,
        });
      }
    }

    // Follow-up completion signals
    if (
      /(?:搞定了|做完了|决定了|解决了|完成了|finished|decided|done with)/i.test(
        clause,
      )
    ) {
      resolvedFollowupQueries.push(clause);
    }

    if (isPureQuestion) continue;

    // Name / preferred address
    const nameCn =
      /(?:^|其实|对了)(?:我叫|我的名字(?:是|叫)|你可以叫我|叫我)([^\s，,。！？!?]{1,20})/.exec(
        clause,
      );
    const nameEn =
      /\b(?:my name is|call me) ([A-Za-z][A-Za-z0-9 _-]{0,24})/i.exec(clause);
    if (nameCn || nameEn) {
      const name = cleanClause((nameCn || nameEn)[1]);
      if (name && !/^(?:什么|谁|哪位|what|who)$/i.test(name)) {
        const mem = makeMemory({
          type: "fact",
          subject: "user:name",
          content: `用户名字/称呼是 ${name}`,
          importance: 0.95,
          confidence: 0.95,
          now,
          isCorrection: true,
        });
        if (mem) memories.push(mem);
      }
    }

    // Location
    const locCn =
      /(?:我住在|我在)([\u4e00-\u9fffA-Za-z0-9]{2,16})(?:住|生活|这边|工作)/.exec(
        clause,
      );
    const locSimple = /^我住在(.{2,20})/.exec(clause);
    const locEn = /\bi live in ([A-Za-z0-9 ,.-]{2,30})/i.exec(clause);
    if (locCn || locSimple || locEn) {
      const loc = cleanClause((locCn || locSimple || locEn)[1]);
      if (loc && !/^(?:哪里|哪儿|where)$/i.test(loc)) {
        const mem = makeMemory({
          type: "fact",
          subject: "user:location",
          content: `用户居住/常驻在 ${loc}`,
          importance: 0.82,
          confidence: 0.9,
          now,
          isCorrection: true,
        });
        if (mem) memories.push(mem);
      }
    }

    // Job / Role
    const roleCn =
      /(?:我是(?:一名|一个|做)?|我的工作是|我的职业是)([\u4e00-\u9fffA-Za-z0-9 /+_-]{2,24})/.exec(
        clause,
      );
    const roleEn = /\bi work as (?:a |an )?([A-Za-z0-9 /+_-]{2,32})/i.exec(
      clause,
    );
    if (
      (roleCn || roleEn) &&
      !/^(?:真的|觉得|说|想|来|去|在|好|很|太|有点|不是)/.test(
        (roleCn?.[1] || "").trim(),
      )
    ) {
      const role = cleanClause((roleCn || roleEn)[1]);
      if (
        role &&
        !/(?:累|困|饿|开心|难过|无聊|谁|什么)/.test(role) &&
        role.length >= 2
      ) {
        const mem = makeMemory({
          type: "fact",
          subject: "user:role",
          content: `用户的职业/身份是 ${role}`,
          importance: 0.8,
          confidence: 0.85,
          now,
          isCorrection: true,
        });
        if (mem) memories.push(mem);
      }
    }

    // Pet / Allergy / Specific personal facts
    const petCn = /我的(?:猫|狗|宠物|小猫|小狗)叫([^\s，,。！？!?]{1,16})/.exec(
      clause,
    );
    if (petCn) {
      const mem = makeMemory({
        type: "fact",
        subject: "user:pet",
        content: cleanClause(clause),
        importance: 0.78,
        confidence: 0.92,
        now,
        isCorrection,
      });
      if (mem) memories.push(mem);
    }
    const allergyCn = /我对(.{1,20})过敏/.exec(clause);
    const allergyEn = /\bi(?:'m| am) allergic to (.{2,30})/i.exec(clause);
    if (allergyCn || allergyEn) {
      const target = cleanClause((allergyCn || allergyEn)[1]);
      const mem = makeMemory({
        type: "fact",
        subject: normalizeSubject("allergy", target),
        content: `用户对 ${target} 过敏`,
        importance: 0.92,
        confidence: 0.95,
        now,
        isCorrection,
      });
      if (mem) memories.push(mem);
    }

    // Negative preferences / dislikes (negation required so "我喜欢不加糖的咖啡" is not misread)
    const dislikeCn =
      /(?:我(?:现在)?(?:不再|不太|很不|不)(?:喜欢|爱)|(?:不再|不太|很不|不)(?:喜欢|爱)|(?:我)?讨厌|(?:我)?受不了|(?:我)?不喝|(?:我)?不吃)(.{1,40})/.exec(
        clause,
      );
    const dislikeEn =
      /\bi (?:don'?t like|dislike|hate|can'?t stand|no longer like) (.{2,50})/i.exec(
        clause,
      );
    if (dislikeCn || dislikeEn) {
      const target = cleanClause((dislikeCn || dislikeEn)[1]).replace(
        /了$/,
        "",
      );
      if (target && !/^(?:什么|吗|呢)$/.test(target)) {
        let subject = normalizeSubject("pref", target);
        if (/(?:咖啡|美式|拿铁|茶|奶茶|可乐|coffee|latte|tea)/i.test(target)) {
          subject = "pref:drink";
        } else if (
          /(?:vs ?code|cursor|vim|neovim|intellij|zed|emacs)/i.test(target)
        ) {
          subject = "pref:editor";
        }
        const mem = makeMemory({
          type: "preference",
          subject,
          content: `用户不喜欢 ${target}`,
          importance: 0.78,
          confidence: 0.88,
          now,
          isCorrection: true,
          polarity: "negative",
        });
        if (mem) memories.push(mem);
      }
      continue;
    }

    // Explicit preference switch (e.g., "我现在改喝拿铁了", "我改用 Cursor 了")
    const switchCn =
      /(?:我)?(?:现在|最近|其实)?(?:改喝|改吃|改用|改成|换成)(?:了)?(.{1,40})/.exec(
        clause,
      );
    if (switchCn) {
      const target = cleanClause(switchCn[1]).replace(/了$/, "");
      if (target && !/^(?:什么|吗|呢)$/.test(target)) {
        let subject = normalizeSubject("pref", target);
        if (
          /(?:改喝)/.test(clause) ||
          /(?:咖啡|美式|拿铁|茶|奶茶|可乐|coffee|latte|tea)/i.test(target)
        ) {
          subject = "pref:drink";
        } else if (
          /(?:vs ?code|cursor|vim|neovim|intellij|zed|emacs)/i.test(target)
        ) {
          subject = "pref:editor";
        }
        const mem = makeMemory({
          type: "preference",
          subject,
          content: `用户喜欢/偏好 ${target}`,
          importance: 0.84,
          confidence: 0.92,
          now,
          isCorrection: true,
          polarity: "positive",
        });
        if (mem) memories.push(mem);
      }
      continue;
    }

    // Positive preferences (supports subject-dropped Chinese follow-up clauses)
    const likeCn =
      /(?:(?:我)?(?:平时|一般|比较|最|挺|很|还是|更)?(?:喜欢|偏爱|最爱|爱喝|爱吃|常用))(.{1,45})/.exec(
        clause,
      );
    const likeEn =
      /\b(?:i (?:really |usually )?(?:like|love|prefer|enjoy)|my favorite [a-z ]+ is) (.{2,50})/i.exec(
        clause,
      );
    if (likeCn || likeEn) {
      const target = cleanClause((likeCn || likeEn)[1]).replace(/了$/, "");
      if (target && !/^(?:什么|吗|呢|what)$/i.test(target)) {
        let subject = normalizeSubject("pref", target);
        if (/(?:咖啡|美式|拿铁|茶|奶茶|可乐|coffee|latte|tea)/i.test(target)) {
          subject = "pref:drink";
        } else if (
          /(?:vs ?code|cursor|vim|neovim|intellij|zed|emacs)/i.test(target)
        ) {
          subject = "pref:editor";
        }
        const mem = makeMemory({
          type: "preference",
          subject,
          content: `用户喜欢/偏好 ${target}`,
          importance: 0.8,
          confidence: 0.88,
          now,
          isCorrection,
          polarity: "positive",
        });
        if (mem) memories.push(mem);
      }
    }

    // Habits
    const habitCn = /(?:我(?:平时|每天|一般|通常|习惯))(.{3,50})/.exec(clause);
    const habitEn = /\bi (?:usually|always|tend to) (.{3,60})/i.exec(clause);
    if ((habitCn || habitEn) && !likeCn && !likeEn) {
      const habit = cleanClause((habitCn || habitEn)[1]);
      if (habit) {
        const mem = makeMemory({
          type: "habit",
          subject: normalizeSubject("habit", habit),
          content: `用户习惯：${habit}`,
          importance: 0.7,
          confidence: 0.8,
          now,
          isCorrection,
        });
        if (mem) memories.push(mem);
      }
    }

    // Ongoing projects / studies
    const projCn =
      /(?:(?:我)?(?:最近|现在|正在)(?:在做|做|开发|写|搞|准备|研究|学习|推进)|我在做(?:一个)?|这个项目(?:叫|是))(.{2,60})/.exec(
        clause,
      );
    const projEn =
      /\b(?:i(?:'m| am) (?:currently )?(?:working on|building|developing|studying|learning)|my project is(?: called)?) (.{2,60})/i.exec(
        clause,
      );
    if (projCn || projEn) {
      const project = cleanClause((projCn || projEn)[1]);
      if (project && !/^(?:什么|啥|what)$/i.test(project)) {
        const mem = makeMemory({
          type: "project",
          subject: normalizeSubject("project", project),
          content: `用户正在做/关注的项目：${project}`,
          importance: 0.85,
          confidence: 0.88,
          now,
          isCorrection,
        });
        if (mem) memories.push(mem);
      }
    }
  }

  // 2. Shared experiences (episode) for notable desktop tasks or substantive exchanges
  if (
    toolUsed &&
    intent === "desktop_task" &&
    text.length >= 4 &&
    assistantText &&
    assistantText.trim()
  ) {
    const ep = makeMemory({
      type: "episode",
      subject: normalizeSubject("episode", text.slice(0, 32)),
      content: `一起处理过任务「${text.slice(0, 60)}」：${assistantText.trim().slice(0, 80)}`,
      importance: 0.48,
      confidence: 0.8,
      source: "episode",
      now,
      expiresAt: now + 30 * 24 * 60 * 60 * 1000,
    });
    if (ep) memories.push(ep);
  }

  return { memories, forgetQueries, followups, resolvedFollowupQueries };
}

module.exports = {
  tokenize,
  cleanClause,
  normalizeSubject,
  makeMemory,
  extractFromTurn,
};
