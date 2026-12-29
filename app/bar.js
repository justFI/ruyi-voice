const $ = (id) => document.getElementById(id);
const input = $("prompt");
const defaultPrompt = input.placeholder;
let wording;
let classicBar = false;
let guideOnly = false;
let debugMode = true;
let thinkingLevel = "medium";
let currentProvider = "";
let capsuleExpanded = false;
let lastStatusText = "";
function isCompactCapsule() {
  return (
    !classicBar &&
    !capsuleExpanded &&
    $("settings").hidden &&
    $("historyPanel").hidden &&
    $("confirmBar").hidden
  );
}
function hasVisibleDebugPanel() {
  if (!debugMode) return false;
  return (
    !$("identity").hidden ||
    !$("trace").hidden ||
    !$("response").hidden ||
    ($("debugControls") && !$("debugControls").hidden)
  );
}
function sendResize() {
  const main = document.querySelector("main");
  if (!main) return;
  sky.send("resize", {
    width: isCompactCapsule() && !hasVisibleDebugPanel() ? 340 : 480,
    height: main.offsetHeight + 32,
  });
}
function syncCapsuleMode() {
  const compact = isCompactCapsule();
  document.body.classList.toggle("capsule", compact);
  document.body.classList.toggle("classic", classicBar);
  document.body.classList.toggle("expanded", capsuleExpanded);
  document.body.classList.toggle("debug", debugMode);
  const typeBtn = $("typeBtn");
  if (typeBtn) {
    typeBtn.classList.toggle("active", capsuleExpanded && !classicBar);
    typeBtn.setAttribute(
      "aria-pressed",
      String(capsuleExpanded && !classicBar),
    );
    typeBtn.title = capsuleExpanded ? "收起输入框" : "输入文字";
    typeBtn.setAttribute("aria-label", typeBtn.title);
  }
  const guideBtn = $("guideBtn");
  if (guideBtn) {
    guideBtn.classList.toggle("active", guideOnly);
    guideBtn.setAttribute("aria-pressed", String(guideOnly));
  }
  const debugBtn = $("debugBtn");
  if (debugBtn) {
    debugBtn.classList.toggle("active", debugMode);
    debugBtn.setAttribute("aria-pressed", String(debugMode));
  }
  const classicToggle = $("classicBarToggle");
  if (classicToggle && !classicToggle.disabled) {
    classicToggle.checked = classicBar;
  }
  const guideToggle = $("guideOnlyToggle");
  if (guideToggle && !guideToggle.disabled) {
    guideToggle.checked = guideOnly;
  }
  const debugToggle = $("debugModeToggle");
  if (debugToggle && !debugToggle.disabled) {
    debugToggle.checked = debugMode;
  }
  sendResize();
}
function setClassicBar(enabled) {
  classicBar = Boolean(enabled);
  if (classicBar) capsuleExpanded = false;
  syncCapsuleMode();
}
function setGuideOnly(enabled) {
  guideOnly = Boolean(enabled);
  refresh();
}
function setDebugMode(enabled) {
  debugMode = Boolean(enabled);
  syncCapsuleMode();
}
function setThinkingLevel(level) {
  const normalized = ["off", "medium", "high"].includes(level)
    ? level
    : "medium";
  thinkingLevel = normalized;
  const quick = $("thinkingLevel");
  if (quick && !quick.disabled) quick.value = normalized;
  const pref = $("thinkingLevelPref");
  if (pref && !pref.disabled) pref.value = normalized;
}
function setQuickProvider(provider) {
  if (!provider) return;
  currentProvider = provider;
  const quick = $("quickProvider");
  if (quick && !quick.disabled) {
    if (!Array.from(quick.options).some((o) => o.value === provider)) {
      quick.add(new Option(provider, provider));
    }
    quick.value = provider;
  }
}
function setCapsuleExpanded(expanded, focusInput = false) {
  if (classicBar) return;
  capsuleExpanded = Boolean(expanded);
  syncCapsuleMode();
  if (capsuleExpanded && focusInput) {
    input.focus();
  }
}
function showConfirm(text) {
  $("confirmText").textContent = text || "是否继续此操作？";
  $("confirmBar").hidden = false;
  syncCapsuleMode();
}
function clearConfirm() {
  if ($("confirmBar").hidden) return;
  $("confirmBar").hidden = true;
  $("confirmText").textContent = "";
  syncCapsuleMode();
}
function applyLanguage(settings) {
  const entry = settings.languages.find((l) => l.id === settings.language);
  wording = entry?.status;
  input.lang = $("answer").lang = entry?.id || "";
  input.placeholder =
    entry?.examples && entry.id !== "en"
      ? "“" + entry.examples[0] + "”"
      : defaultPrompt;
  if (typeof settings?.classicBar === "boolean") {
    classicBar = settings.classicBar;
    if (classicBar) capsuleExpanded = false;
  }
  if (typeof settings?.guideOnly === "boolean") {
    guideOnly = settings.guideOnly;
  }
  if (settings) {
    debugMode = settings.debugMode !== false;
  }
  if (settings?.thinkingLevel) {
    setThinkingLevel(settings.thinkingLevel);
  }
  if (settings?.provider) {
    setQuickProvider(settings.provider);
  }
  refresh();
}
let voice = false,
  busy = false,
  hasReply = false,
  activityText = "",
  stream,
  context,
  recorder,
  display,
  opening,
  speaker,
  speakerUrl,
  speakTurnId = 0,
  speakSeq = 0,
  abortedSpeakTurnId = null,
  ttsSynthesizing = false,
  ttsPlaying = false,
  ttsQuietUntil = 0,
  version = 0;
const speakQueue = [];
function isTtsBlockingMic() {
  return (
    ttsSynthesizing ||
    ttsPlaying ||
    speakQueue.length > 0 ||
    Date.now() < ttsQuietUntil
  );
}
function stopSpeech() {
  const wasActive = ttsSynthesizing || ttsPlaying || speakQueue.length > 0;
  if (speakTurnId) abortedSpeakTurnId = speakTurnId;
  speakTurnId = 0;
  speakSeq++;
  speakQueue.length = 0;
  ttsSynthesizing = false;
  ttsPlaying = false;
  if (wasActive) ttsQuietUntil = Date.now() + 250;
  if (speaker) {
    speaker.onended = null;
    speaker.onerror = null;
    speaker.pause();
    speaker.src = "";
    speaker = null;
  }
  if (speakerUrl) {
    URL.revokeObjectURL(speakerUrl);
    speakerUrl = null;
  }
}
function drainSpeechQueue() {
  if (speaker) return;
  if (!speakQueue.length) {
    if (ttsPlaying && !ttsSynthesizing) {
      ttsPlaying = false;
      ttsQuietUntil = Date.now() + 650;
    }
    return;
  }
  const bytes = speakQueue.shift();
  if (!bytes) {
    drainSpeechQueue();
    return;
  }
  ttsPlaying = true;
  const turn = speakTurnId;
  const seq = speakSeq;
  const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
  const audio = new Audio(url);
  audio.volume = 0.72;
  speaker = audio;
  speakerUrl = url;
  let settled = false;
  const advance = () => {
    if (settled) return;
    settled = true;
    if (speaker === audio) {
      speaker.onended = null;
      speaker.onerror = null;
      speaker = null;
    }
    if (speakerUrl === url) {
      URL.revokeObjectURL(url);
      speakerUrl = null;
    } else {
      URL.revokeObjectURL(url);
    }
    if (seq === speakSeq && turn === speakTurnId) {
      drainSpeechQueue();
    }
  };
  audio.onended = advance;
  audio.onerror = advance;
  audio.play().catch(advance);
}
function playSpeech(bytes) {
  stopSpeech();
  if (!bytes) return;
  ttsPlaying = true;
  speakQueue.push(bytes);
  drainSpeechQueue();
}
function enqueueSpeech(payload) {
  if (!payload || !payload.audio) return;
  const { id, audio } = payload;
  if (
    typeof id === "number" &&
    abortedSpeakTurnId != null &&
    id <= abortedSpeakTurnId
  )
    return;
  if (id !== speakTurnId) {
    stopSpeech();
    speakTurnId = id;
  }
  ttsPlaying = true;
  speakQueue.push(audio);
  if (!speaker) drainSpeechQueue();
}
const video = document.createElement("video");
video.muted = true;
new ResizeObserver(() => sendResize()).observe(document.querySelector("main"));
new MutationObserver(() => {
  if (!$("settings").hidden && typeof prefs !== "undefined" && prefs) {
    if (typeof prefs.classicBar === "boolean") classicBar = prefs.classicBar;
    if (typeof prefs.guideOnly === "boolean") guideOnly = prefs.guideOnly;
    debugMode = prefs.debugMode !== false;
    if (prefs.thinkingLevel) setThinkingLevel(prefs.thinkingLevel);
    if (prefs.provider) setQuickProvider(prefs.provider);
  }
  syncCapsuleMode();
}).observe($("settings"), { attributes: true, attributeFilter: ["hidden"] });
function refresh() {
  const text = !!input.value.trim();
  $("go").classList.toggle("text", text);
  $("go").classList.toggle("voice", voice);
  $("go").title = text ? "Run command" : voice ? "End voice" : "Start voice";
  $("go").setAttribute("aria-label", $("go").title);
  $("stop").hidden = !busy && !voice;
  $("state").textContent = activityText
    ? activityText
    : voice
      ? prefs?.liveModels?.[prefs.provider] || prefs?.provider === "minicpm"
        ? "Sharing mic + screen"
        : wording?.listening || "Listening"
      : busy
        ? wording?.working || "Working"
        : "";
  $("identity").classList.toggle("listening", voice);
  const capsuleStatus = $("capsuleStatus");
  const capsuleText = $("capsuleText");
  if (capsuleStatus && capsuleText) {
    capsuleStatus.classList.toggle("listening", voice);
    capsuleStatus.classList.toggle("working", busy && !voice);
    capsuleText.textContent = activityText
      ? activityText
      : voice
        ? wording?.listening
          ? wording.listening + "…"
          : "正在聆听…"
        : busy
          ? wording?.working
            ? wording.working + "…"
            : "正在处理…"
          : lastStatusText
            ? lastStatusText
            : guideOnly
              ? "指路模式"
              : "随时开口…";
  }
  syncCapsuleMode();
}
function isTransientStatus(text) {
  return /^(?:Listening…|Looking…|Thinking…|Checking…|Connecting|Transcribing|Preparing|Loading|click…|scroll…|move…|type…|press…|open…|wait…|double click…|right click…)/.test(
    text,
  );
}
function status(text) {
  if (!text) {
    hasReply = false;
    activityText = "";
    lastStatusText = "";
    $("response").hidden = true;
    $("answer").textContent = "";
    refresh();
    return;
  }
  if (hasReply && isTransientStatus(text)) {
    activityText =
      wording && text === "Listening…"
        ? wording.listening + "…"
        : text.replace(/…$/, "") + "…";
    refresh();
    return;
  }
  if ($("settings").hidden) $("response").hidden = false;
  const formatted =
    wording && text === "Listening…"
      ? wording.listening + "…"
      : wording && text === "Done"
        ? wording.done
        : text;
  $("answer").textContent = formatted;
  $("answer").scrollTop = $("answer").scrollHeight;
  lastStatusText = text === "Done" ? "" : formatted;
  refresh();
}
function showReply(text) {
  activityText = "";
  lastStatusText = "";
  hasReply = Boolean(text);
  $("response").hidden = !text || !$("settings").hidden;
  $("answer").textContent =
    wording && text === "Done" ? wording.done : text || "";
  $("answer").scrollTop = $("answer").scrollHeight;
  refresh();
}
function addTrace(text) {
  if (!text) return;
  const list = $("trace");
  const item = document.createElement("li");
  item.textContent = text;
  list.append(item);
  while (list.childElementCount > 60) list.firstChild.remove();
  if ($("settings").hidden) list.hidden = false;
  list.scrollTop = list.scrollHeight;
  sendResize();
}
function clearTrace() {
  const list = $("trace");
  list.replaceChildren();
  list.hidden = true;
  sendResize();
}
function formatClock(ms) {
  const d = new Date(ms);
  return (
    String(d.getHours()).padStart(2, "0") +
    ":" +
    String(d.getMinutes()).padStart(2, "0")
  );
}
function renderHistory(items) {
  const box = $("historyList");
  box.replaceChildren();
  if (!items?.length) {
    const empty = document.createElement("div");
    empty.className = "historyEmpty";
    empty.textContent = "还没有执行过指令";
    box.append(empty);
    return;
  }
  const labels = {
    done: "完成",
    running: "执行中",
    stopped: "已停",
    error: "异常",
  };
  for (const entry of items) {
    const card = document.createElement("div");
    card.className = "historyItem";
    const top = document.createElement("div");
    top.className = "historyTop";
    const cmd = document.createElement("div");
    cmd.className = "historyCmd";
    cmd.textContent = (entry.source === "voice" ? "🎙 " : "⌨ ") + entry.command;
    const rerun = document.createElement("button");
    rerun.type = "button";
    rerun.className = "historyRerun";
    rerun.textContent = "重跑";
    rerun.onclick = () => {
      $("historyPanel").hidden = true;
      syncCapsuleMode();
      sky.send("command", entry.command);
    };
    top.append(cmd, rerun);
    card.append(top);
    const meta = document.createElement("div");
    meta.className = "historyMeta";
    const badge = document.createElement("span");
    badge.className = "historyBadge " + (entry.status || "");
    badge.textContent = labels[entry.status] || "完成";
    const time = document.createElement("span");
    time.textContent = formatClock(entry.at);
    meta.append(badge, time);
    card.append(meta);
    if (entry.outcome && entry.outcome !== "Done") {
      const out = document.createElement("div");
      out.className = "historyOutcome";
      out.textContent = entry.outcome;
      card.append(out);
    }
    if (entry.steps?.length) {
      const details = document.createElement("details");
      details.className = "historySteps";
      const summary = document.createElement("summary");
      summary.textContent = `查看过程（${entry.steps.length} 步）`;
      const ul = document.createElement("ul");
      for (const line of entry.steps) {
        const li = document.createElement("li");
        li.textContent = line;
        ul.append(li);
      }
      details.append(summary, ul);
      card.append(details);
    }
    box.append(card);
  }
}
async function toggleHistory() {
  const panel = $("historyPanel");
  if (!panel.hidden) {
    panel.hidden = true;
    syncCapsuleMode();
    if (classicBar || capsuleExpanded) input.focus();
    return;
  }
  const items = await sky.invoke("history");
  renderHistory(items);
  panel.hidden = false;
  syncCapsuleMode();
}
$("historyBtn").onclick = () => toggleHistory().catch(fail);
$("closeHistoryBtn").onclick = () => {
  $("historyPanel").hidden = true;
  syncCapsuleMode();
  if (classicBar || capsuleExpanded) input.focus();
};
$("clearHistoryBtn").onclick = async () => {
  const items = await sky.invoke("clearHistory");
  renderHistory(items);
};
$("typeBtn").onclick = () => {
  setCapsuleExpanded(!capsuleExpanded, !capsuleExpanded);
};
async function toggleGuideOnly(next) {
  const btn = $("guideBtn");
  const toggle = $("guideOnlyToggle");
  btn.disabled = true;
  if (toggle) toggle.disabled = true;
  try {
    await sky.invoke("guideOnly", next);
    setGuideOnly(next);
    if (typeof prefs !== "undefined" && prefs) prefs.guideOnly = next;
  } catch (e) {
    setGuideOnly(guideOnly);
    fail(e);
  } finally {
    btn.disabled = false;
    if (toggle) toggle.disabled = false;
  }
}
$("guideBtn").onclick = () => toggleGuideOnly(!guideOnly);
$("guideOnlyToggle").onchange = () =>
  toggleGuideOnly($("guideOnlyToggle").checked);
async function toggleDebugMode(next) {
  const btn = $("debugBtn");
  const toggle = $("debugModeToggle");
  if (btn) btn.disabled = true;
  if (toggle) toggle.disabled = true;
  try {
    await sky.invoke("debugMode", next);
    setDebugMode(next);
    if (typeof prefs !== "undefined" && prefs) prefs.debugMode = next;
  } catch (e) {
    setDebugMode(debugMode);
    fail(e);
  } finally {
    if (btn) btn.disabled = false;
    if (toggle) toggle.disabled = false;
  }
}
$("debugBtn").onclick = () => toggleDebugMode(!debugMode);
$("debugModeToggle").onchange = () =>
  toggleDebugMode($("debugModeToggle").checked);
async function changeThinkingLevel(next) {
  const quick = $("thinkingLevel");
  const pref = $("thinkingLevelPref");
  if (quick) quick.disabled = true;
  if (pref) pref.disabled = true;
  try {
    await sky.invoke("thinkingLevel", next);
    setThinkingLevel(next);
    if (typeof prefs !== "undefined" && prefs) {
      prefs.thinkingLevel = thinkingLevel;
    }
  } catch (e) {
    setThinkingLevel(thinkingLevel);
    fail(e);
  } finally {
    if (quick) quick.disabled = false;
    if (pref) pref.disabled = false;
  }
}
$("thinkingLevel").onchange = () =>
  changeThinkingLevel($("thinkingLevel").value);
$("thinkingLevelPref").onchange = () =>
  changeThinkingLevel($("thinkingLevelPref").value);
$("quickProvider").onchange = async () => {
  const select = $("quickProvider");
  const next = select.value;
  const prev =
    currentProvider || (typeof prefs !== "undefined" ? prefs?.provider : "");
  select.disabled = true;
  try {
    const res = await sky.invoke("quickProvider", next);
    const appliedProvider =
      (res && typeof res === "object" && res.provider) || next;
    const appliedModel =
      (res && typeof res === "object" && res.model) ||
      (typeof prefs !== "undefined" ? prefs?.models?.[appliedProvider] : "");
    setQuickProvider(appliedProvider);
    if (typeof prefs !== "undefined" && prefs) {
      prefs.provider = appliedProvider;
      if (appliedModel && prefs.models) {
        prefs.models[appliedProvider] = appliedModel;
      }
    }
    if (typeof displayModel === "function") {
      displayModel(appliedProvider, appliedModel);
    }
  } catch (e) {
    if (prev) setQuickProvider(prev);
    fail(e);
  } finally {
    select.disabled = false;
  }
};
$("classicBarToggle").onchange = async () => {
  const toggle = $("classicBarToggle");
  const next = toggle.checked;
  toggle.disabled = true;
  try {
    await sky.invoke("classicBar", next);
    setClassicBar(next);
    if (typeof prefs !== "undefined" && prefs) prefs.classicBar = next;
  } catch (e) {
    toggle.checked = classicBar;
    fail(e);
  } finally {
    toggle.disabled = false;
  }
};
$("confirmYes").onclick = () => {
  clearConfirm();
  sky.send("confirmDecision", true);
};
$("confirmNo").onclick = () => {
  clearConfirm();
  sky.send("confirmDecision", false);
};
function fail(e) {
  status(
    e.message.replace(/^Error invoking remote method '[^']+': Error: /, ""),
  );
}
input.oninput = () => {
  refresh();
  if (input.value.length === 1 && $("settings").hidden) sky.send("warm");
};
$("dismiss").onclick = () => {
  status("");
  clearTrace();
};
function release() {
  version++;
  if (recorder?.state === "recording") recorder.stop();
  if (display) {
    display.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
  }
  display = null;
  video.srcObject = null;
  frameCanvas.width = 0;
  opening = null;
}
function reset() {
  stopSpeech();
  release();
  context?.close();
  context = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  voice = busy = false;
  refresh();
}
async function startVoice(automatic) {
  const v = version;
  const session = await sky.invoke("voice", automatic);
  if (v !== version || !session) return;
  voice = true;
  refresh();
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  if (v !== version) {
    mic.getTracks().forEach((t) => t.stop());
    return;
  }
  stream = mic;
  stream.getAudioTracks()[0].onended = () => {
    if (stream === mic) sky.send("stop");
  };
  context = new AudioContext({ sampleRate: session.rate || 24000 });
  await context.audioWorklet.addModule("audio.js");
  if (v !== version) return;
  const processor = new AudioWorkletNode(context, "pcm");
  processor.port.onmessage = (e) => {
    if (voice && !isTtsBlockingMic()) sky.send("audio", e.data);
  };
  context
    .createMediaStreamSource(stream)
    .connect(processor)
    .connect(context.destination);
  await context.resume();
  if (v === version && session.capture) await capture();
}
$("command").onsubmit = async (e) => {
  e.preventDefault();
  if (!$("settings").hidden) return;
  if (input.value.trim()) {
    $("historyPanel").hidden = true;
    sky.send("command", input.value);
    input.value = "";
    if (!classicBar) capsuleExpanded = false;
    refresh();
  } else if (voice) sky.send("stop");
  else await beginVoice();
};
async function beginVoice(automatic = false) {
  try {
    if (!prefs?.onboarded) {
      await openSettings();
      return;
    }
    await startVoice(automatic);
  } catch (e) {
    sky.send("stop");
    setTimeout(() => fail(e), 60);
  }
}
$("stop").onclick = () => sky.send("stop");
document.onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    if (!$("confirmBar").hidden) {
      clearConfirm();
      sky.send("confirmDecision", false);
    } else if (!$("settings").hidden) $("back").click();
    else if (!$("historyPanel").hidden) $("closeHistoryBtn").click();
    else if (!classicBar && capsuleExpanded) setCapsuleExpanded(false);
    else sky.send("hide");
    return;
  }
  if (
    !classicBar &&
    !capsuleExpanded &&
    $("settings").hidden &&
    $("historyPanel").hidden &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey
  ) {
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === " " && tag === "BUTTON") return;
    if (e.key === "Process") {
      setCapsuleExpanded(true, true);
      return;
    }
    if (e.key.length === 1) {
      e.preventDefault();
      setCapsuleExpanded(true, true);
      input.value += e.key;
      input.setSelectionRange(input.value.length, input.value.length);
      refresh();
      if (input.value.length === 1) sky.send("warm");
    }
  }
};
function capture() {
  if (opening) return opening;
  const v = version;
  opening = (async () => {
    // Chromium keeps to a frame rate by dropping frames, even the last one
    // before the screen goes still. Then every picture is an old one.
    const s = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false,
    });
    if (v !== version) {
      s.getTracks().forEach((t) => t.stop());
      throw Error("Cancelled");
    }
    display = s;
    const track = s.getVideoTracks()[0];
    if (track) {
      track.onended = () => {
        if (display === s) sky.send("stop");
      };
    }
    video.srcObject = s;
    await video.play();
  })();
  return opening;
}
const frameCanvas = document.createElement("canvas");
async function media(kind, arg) {
  if (arg?.switchDisplay) release();
  await capture();
  if (kind === "record") {
    const parts = [];
    const blob = await new Promise((resolve, reject) => {
      recorder = new MediaRecorder(display, { mimeType: "video/webm" });
      const current = recorder;
      current.ondataavailable = (e) => parts.push(e.data);
      current.onerror = () => reject(Error("Recording failed"));
      current.onstop = () => resolve(new Blob(parts));
      current.start();
      setTimeout(() => {
        if (current.state === "recording") current.stop();
      }, arg * 1000);
    });
    return blob.arrayBuffer();
  }
  if (!video.videoWidth || !video.videoHeight) {
    await new Promise((resolve) => {
      const check = () => {
        if (video.videoWidth && video.videoHeight) resolve();
        else setTimeout(check, 15);
      };
      setTimeout(resolve, 400);
      check();
    });
  }
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || !h) throw Error("Screen capture not ready.");
  const c = kind === "crop" ? document.createElement("canvas") : frameCanvas;
  const r = kind === "crop" ? arg : { x: 0, y: 0, w: 1000, h: 1000 };
  const scale = kind === "crop" ? 1 : Math.min(1, 1440 / Math.max(w, h));
  const width = Math.max(1, Math.round(((w * r.w) / 1000) * scale));
  const height = Math.max(1, Math.round(((h * r.h) / 1000) * scale));
  if (c.width !== width) c.width = width;
  if (c.height !== height) c.height = height;
  c.getContext("2d").drawImage(
    video,
    (w * r.x) / 1000,
    (h * r.y) / 1000,
    (w * r.w) / 1000,
    (h * r.h) / 1000,
    0,
    0,
    c.width,
    c.height,
  );
  if (kind === "crop") return c.toDataURL();
  return {
    url: c.toDataURL("image/jpeg", 0.82),
    videoWidth: w,
    videoHeight: h,
  };
}
sky.on("ui", async (name, data) => {
  if (name && typeof name === "object" && typeof name.type === "string") {
    data = name;
    name = name.type;
  }
  if (name === "updateProgress") {
    $("checkUpdates").disabled = !!data;
    $("updateStatus").textContent = data || "Updates from GitHub";
    return;
  }
  switch (name) {
    case "setup":
      input.value = data;
      refresh();
      if ($("settings").hidden) $("gear").click();
      break;
    case "reconnect":
      if ($("settings").hidden) openSettings(null, true);
      break;
    case "model":
      displayModel(prefs.provider, data);
      break;
    case "focus":
      if (classicBar || capsuleExpanded) input.focus();
      break;
    case "status":
      status(data);
      break;
    case "reply":
      showReply(data);
      break;
    case "activity":
      activityText = data || "";
      refresh();
      break;
    case "confirm":
      showConfirm(typeof data === "string" ? data : data?.text);
      break;
    case "confirmClear":
      clearConfirm();
      break;
    case "guideOnly":
      setGuideOnly(typeof data === "boolean" ? data : Boolean(data?.enabled));
      if (typeof prefs !== "undefined" && prefs) prefs.guideOnly = guideOnly;
      break;
    case "classicBar":
      setClassicBar(typeof data === "boolean" ? data : Boolean(data?.enabled));
      if (typeof prefs !== "undefined" && prefs) prefs.classicBar = classicBar;
      break;
    case "debugMode":
      setDebugMode(typeof data === "boolean" ? data : data?.enabled !== false);
      if (typeof prefs !== "undefined" && prefs) prefs.debugMode = debugMode;
      break;
    case "thinkingLevel":
      setThinkingLevel(
        typeof data === "string"
          ? data
          : data?.level || data?.thinkingLevel || "medium",
      );
      if (typeof prefs !== "undefined" && prefs) {
        prefs.thinkingLevel = thinkingLevel;
      }
      break;
    case "provider": {
      const p = typeof data === "string" ? data : data?.provider;
      const m =
        typeof data === "object" && data?.model
          ? data.model
          : typeof prefs !== "undefined"
            ? prefs?.models?.[p]
            : "";
      if (p) {
        setQuickProvider(p);
        if (typeof prefs !== "undefined" && prefs) {
          prefs.provider = p;
          if (m && prefs.models) prefs.models[p] = m;
        }
        if (typeof displayModel === "function") displayModel(p, m);
      }
      break;
    }
    case "draft":
      $("draftText").textContent = data || "";
      $("draft").hidden = !data || !$("settings").hidden;
      break;
    case "trace":
      addTrace(data);
      break;
    case "traceClear":
      clearTrace();
      break;
    case "historyUpdated":
      if (!$("historyPanel").hidden) renderHistory(data);
      break;
    case "openAbout":
      await openSettings();
      tabs("Options");
      $("aboutLicenses").open = true;
      $("aboutLicenses").scrollIntoView({ block: "nearest" });
      break;
    case "trialExpired":
      if (prefs) prefs.trial = data;
      displayModel("trial", prefs?.models?.trial || "deepseek-flash");
      break;
    case "busy":
      busy = data;
      refresh();
      break;
    case "reset":
      reset();
      break;
    case "release":
      release();
      break;
    case "cancel":
      stopSpeech();
      if (recorder?.state === "recording") recorder.stop();
      break;
    case "speakStart":
      ttsSynthesizing = true;
      break;
    case "speak":
      playSpeech(data);
      break;
    case "speakChunk":
      enqueueSpeech(data);
      break;
    case "speakEnd":
      ttsSynthesizing = false;
      if (!speaker && !speakQueue.length) {
        if (ttsPlaying) {
          ttsPlaying = false;
          ttsQuietUntil = Date.now() + 650;
        }
      }
      break;
    case "stopSpeak":
      stopSpeech();
      break;
    case "media":
      try {
        sky.send("result", data.id, await media(data.kind, data.arg));
      } catch (e) {
        sky.send("result", data.id, null, e.message);
      }
  }
});
setThinkingLevel(thinkingLevel);
syncCapsuleMode();
if (classicBar || capsuleExpanded) input.focus();
