const { local } = require("../commands");

const MEMORY_RECALL_PATTERNS = [
  /你还记得|记不记得|记得我|我之前(?:说|提|聊)|上次(?:我们)?(?:聊|说|提到)|我们上次/,
  /(?:帮我|请)?记住(?:一下|我|这|这个|一件事)?|别忘了(?:我|这)?|写进记忆|记下来/,
  /(?:忘掉|忘记|删除|清除|清空)(?:我)?(?:关于.+?的)?记忆|别再记着/,
  /你对我了解|关于我你知道|我叫什么|我是谁|我喜欢什么|我的偏好|我在做什么项目|我最近在忙什么/,
  /\b(?:do you remember|remember when|remember that i|please remember|don'?t forget|what do you know about me|what did i (?:say|tell|mention)|what(?:'s| is) my name|what do i like|my preferences|what am i working on|forget (?:that|about|my memory)|clear (?:my )?memor(?:y|ies))\b/i,
];

const DESKTOP_CONTINUATION_PATTERNS = [
  /^原任务是「/,
  /^当前任务原本是「/,
  /^(?:继续|接着做|继续执行|再试一次|continue|keep going|go on)$/i,
];

const SCREEN_REFERENCE_PATTERNS = [
  /屏幕|画面|界面|窗口|网页|页面|桌面|按钮|图标|弹窗|标签页|光标|鼠标|截图|截屏|录屏/,
  /(?:操作|控制|接管|查看|看看|帮我用|用一下)(?:我的|这台|当前|一下)?(?:电脑|mac|桌面|系统)/i,
  /切(?:换)?(?:到)?(?:工作|桌面|控制|操作)模式|(?:工作|桌面)模式/,
  /(?:左上角|右上角|左下角|右下角|正中间|中间按钮|点这里|点那里|点中间|这里|那里)/,
  /(?:这个|当前|上面|下面|左边|右边)(?:按钮|窗口|页面|图标|弹窗|链接|表格|文件|应用|软件|菜单|输入框|视频|图)/,
  /(?:看一下|看看|检查)(?:现在|当前|我的)?(?:屏幕|页面|窗口|桌面|画面|界面|电脑|这个)/,
  /(?:标注|高亮|框出来|指出来|指一下)/,
  /\b(?:screen|desktop|window|tab|button|icon|cursor|mouse|dialog|popup|screenshot|screen ?recording|highlight|point (?:to|at)|what(?:'s| is) (?:this|that|on (?:my |the )?screen)|check (?:my |the )?screen|look at (?:this|the screen)|control (?:my |the )?(?:computer|mac|pc|desktop)|(?:work|desktop) mode)\b/i,
];

const DESKTOP_ACTION_PATTERNS = [
  /(?:打开|关掉|关闭|退出|启动|切到|切换(?:到|应用|窗口)?|最小化|最大化|全屏|重启|刷新)/,
  /(?:点一下|点击|双击|右键|左键|拖动|拖拽|滚动|往下滑|往上滑|下滑|上滑|翻页|下一页|上一页|滚到底|滑到底)/,
  /(?:帮我|给我|请|先|把.+)输入|打字|粘贴|复制|剪切|保存文件|另存为/,
  /(?:发给|发到|发条|发送(?:消息|邮件|文件|图片|给|到))/,
  /(?:搜索|搜一下|查一下|帮我查|帮我找|去查|搜一搜|查下|找一下)/,
  /(?:整理(?:桌面|文件|页面|表格|一下)|压缩(?:一下|文件|视频)|下载|安装|卸载|新建(?:窗口|标签|文件|文档)|删除(?:文件|这个|那个))/,
  /(?:帮我|给我|去|开始|马上|立刻)(?:干活|工作|处理|操作|控制)/,
  /(?:播放|暂停播放|下一首|上一首|静音|调大音量|调小音量|录屏|截图|截屏)/,
  /\b(?:click|double[- ]?click|right[- ]?click|scroll|swipe|drag|type |press |shortcut|open |launch |close |quit |switch to |minimize|maximize|next page|previous page|go to the end|show me more|organize|tidy|copy|paste|screenshot|record (?:the )?screen|search (?:for|google|web|in))\b/i,
];

const PURE_CHAT_PATTERNS = [
  /^(?:你好|您好|嗨|哈喽|早安|早上好|午安|下午好|晚上好|晚安|在吗|如意)(?:呀|啊|嘛|呢|哦|哈|如意)*(?:[，,！!。.\s]*(?:你好|早安|晚上好|在吗|今天|最近|心情|吃了吗|干嘛呢|忙吗|怎么样|聊|好久不见|如意).*|[！!。.\s?？]*)$/,
  /^(?:hi|hello|hey|good morning|good evening|good night|yo|how are you|what's up)\b/i,
  /(?:今天|最近|昨晚|刚刚)?(?:好累|太累|很累|睡得不好|失眠|开心|高兴|难过|郁闷|烦躁|焦虑|崩溃|压力大|无聊|饿了|困了)/,
  /(?:陪我聊|聊会儿|聊两句|想聊|聊点|聊一聊|聊聊|讲个笑话|说个笑话|你觉得|你怎么看|有什么看法|你认为|推荐一下|帮我想想|给我建议|天气不错|吃什么)/,
  /^(?:我们来|咱们)(?:继续)?(?:聊|看看|讨论)/,
  /^(?:我叫|我的名字|我喜欢|我不喜欢|我讨厌|我平时|我习惯|我最近在|我正在做|我在.+工作|我住在|其实我|对了)/,
  /(?:方案|想法|思路).*(?:还没想好|搞定了|完成了|再继续聊|明天再)/,
  /\b(?:i'?m (?:tired|exhausted|happy|sad|bored|stressed|working on)|i (?:like|love|hate|prefer|live in|work at)|my name is|what do you think|tell me a joke|let'?s chat|how are you)\b/i,
];

const APP_MENTION_PATTERN =
  /(?:浏览器|chrome|safari|edge|arc|firefox|微信|wechat|企业微信|飞书|lark|钉钉|finder|访达|终端|terminal|iterm|备忘录|notes|日历|calendar|计算器|网易云|spotify|slack|discord|telegram|电报|vs ?code|cursor|xcode|twitter|推特|x\.com|微博|知乎|小红书|b站|哔哩哔哩|bilibili|youtube|油管|抖音|快手|github|gmail|notion|figma|淘宝|京东|美团|百度|谷歌|google|邮箱|mail|settings|设置)/i;

const IMPERATIVE_PREFIX =
  /^(?:帮我|请|麻烦|给我|先把|把|去|赶紧|立刻|马上|看下|看看|刷一下|总结|汇总|归纳|浏览|查看|读取|抓取|提取)/;

/**
 * Classifies user input into:
 * - "desktop_task": needs screen capture and desktop tool
 * - "memory_recall": conversational memory query / explicit remember / forget (no screen, no desktop tools)
 * - "chat": casual conversation, discussion, emotional sharing, Q&A (no screen, no desktop tools)
 */
function classifyIntent(input, context = {}) {
  if (context.forceDesktop) {
    return {
      intent: "desktop_task",
      needsScreen: true,
      needsTools: true,
      confidence: 1,
      reason: "forced_desktop",
    };
  }
  if (context.hasRawAudio && (!input || !String(input).trim())) {
    return {
      intent: "desktop_task",
      needsScreen: true,
      needsTools: true,
      confidence: 0.9,
      reason: "raw_audio_passthrough",
    };
  }

  const text = typeof input === "string" ? input.trim() : "";
  if (!text) {
    return {
      intent: "chat",
      needsScreen: false,
      needsTools: false,
      confidence: 0.5,
      reason: "empty_input",
    };
  }

  // Exact built-in desktop shortcut always counts as desktop_task.
  if (local(text, context.language)) {
    return {
      intent: "desktop_task",
      needsScreen: true,
      needsTools: true,
      confidence: 0.98,
      reason: "local_shortcut",
    };
  }

  // Busy speech merge/conflict or continuation prompts.
  if (DESKTOP_CONTINUATION_PATTERNS.some((p) => p.test(text))) {
    if (
      /^(?:继续|接着做|继续执行|再试一次|continue|keep going|go on)$/i.test(
        text,
      ) &&
      context.lastIntent === "chat"
    ) {
      return {
        intent: "chat",
        needsScreen: false,
        needsTools: false,
        confidence: 0.8,
        reason: "chat_continuation",
      };
    }
    return {
      intent: "desktop_task",
      needsScreen: true,
      needsTools: true,
      confidence: 0.92,
      reason: "desktop_continuation",
    };
  }

  const hasScreenRef = SCREEN_REFERENCE_PATTERNS.some((p) => p.test(text));
  const hasDesktopAction = DESKTOP_ACTION_PATTERNS.some((p) => p.test(text));
  const hasMemoryCue = MEMORY_RECALL_PATTERNS.some((p) => p.test(text));
  const hasAppWithImperative =
    APP_MENTION_PATTERN.test(text) &&
    (IMPERATIVE_PREFIX.test(text) ||
      /(?:里|上|中).*(?:看|找|发|点|开|总结|查|刷)/.test(text) ||
      /(?:总结|汇总|归纳|看下|看看|刷一下|查看|读取|抓取|打开|搜索|找)/.test(
        text,
      ));

  // Explicit desktop/screen requests take priority over memory/chat cues
  // (e.g. "打开备忘录记住这个" needs desktop tools).
  if (hasScreenRef || hasDesktopAction || hasAppWithImperative) {
    // Guard against autobiographical statements like "我平时喜欢打开音乐写代码"
    // or "我讨厌弹窗" that mention an app/action in a purely personal preference statement.
    const isPersonalStatementOnly =
      !hasScreenRef &&
      !IMPERATIVE_PREFIX.test(text) &&
      /^(?:我平时|我一般|我喜欢|我不喜欢|我讨厌|我习惯|i (?:usually|always|like|love|hate|prefer))/i.test(
        text,
      );
    if (!isPersonalStatementOnly) {
      return {
        intent: "desktop_task",
        needsScreen: true,
        needsTools: true,
        confidence: hasScreenRef && hasDesktopAction ? 0.96 : 0.88,
        reason: hasScreenRef
          ? "screen_reference"
          : hasDesktopAction
            ? "desktop_action"
            : "app_imperative",
      };
    }
  }

  if (hasMemoryCue) {
    return {
      intent: "memory_recall",
      needsScreen: false,
      needsTools: false,
      confidence: 0.92,
      reason: "memory_cue",
    };
  }

  if (PURE_CHAT_PATTERNS.some((p) => p.test(text))) {
    return {
      intent: "chat",
      needsScreen: false,
      needsTools: false,
      confidence: 0.9,
      reason: "chat_pattern",
    };
  }

  // Default: keep screen and desktop tools available so ambiguous tasks are never blocked.
  // The model can still reply conversationally without invoking tools if no action is needed.
  return {
    intent: "desktop_task",
    needsScreen: true,
    needsTools: true,
    confidence: 0.65,
    reason: "default_desktop",
  };
}

/**
 * Optional lightweight model fallback when rule confidence is low.
 */
async function classifyIntentWithModel({
  request,
  endpoint,
  key = "",
  model,
  text,
  extraBody = {},
  signal,
}) {
  const rule = classifyIntent(text);
  if (rule.confidence >= 0.8 || !request || !endpoint || !model) {
    return rule;
  }
  try {
    const res = await request(endpoint, {
      method: "POST",
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(6000)])
        : AbortSignal.timeout(6000),
      headers: {
        ...(key ? { Authorization: "Bearer " + key } : {}),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        max_tokens: 16,
        ...extraBody,
        messages: [
          {
            role: "system",
            content:
              "Classify the user's utterance into one label: CHAT, MEMORY_RECALL, or DESKTOP_TASK. Reply with only the single label.",
          },
          { role: "user", content: text },
        ],
      }),
    });
    if (!res.ok) return rule;
    const verdict = (await res.json()).choices?.[0]?.message?.content
      ?.trim()
      .toUpperCase();
    if (verdict?.includes("DESKTOP_TASK")) {
      return {
        intent: "desktop_task",
        needsScreen: true,
        needsTools: true,
        confidence: 0.85,
        reason: "model_fallback",
      };
    }
    if (verdict?.includes("MEMORY_RECALL")) {
      return {
        intent: "memory_recall",
        needsScreen: false,
        needsTools: false,
        confidence: 0.85,
        reason: "model_fallback",
      };
    }
    if (verdict?.includes("CHAT")) {
      return {
        intent: "chat",
        needsScreen: false,
        needsTools: false,
        confidence: 0.85,
        reason: "model_fallback",
      };
    }
    return rule;
  } catch {
    return rule;
  }
}

module.exports = {
  classifyIntent,
  classifyIntentWithModel,
};
