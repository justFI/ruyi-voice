const $ = (id) => document.getElementById(id);
const input = $("prompt");
const defaultPrompt = input.placeholder;
let wording;
function applyLanguage(settings) {
  const entry = settings.languages.find((l) => l.id === settings.language);
  wording = entry?.status;
  input.lang = $("answer").lang = entry?.id || "";
  input.placeholder =
    entry?.examples && entry.id !== "en"
      ? "“" + entry.examples[0] + "”"
      : defaultPrompt;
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
  version = 0;
function stopSpeech() {
  if (speaker) {
    speaker.pause();
    speaker.src = "";
    speaker = null;
  }
  if (speakerUrl) {
    URL.revokeObjectURL(speakerUrl);
    speakerUrl = null;
  }
}
function playSpeech(bytes) {
  stopSpeech();
  const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
  const audio = new Audio(url);
  audio.volume = 0.72;
  speaker = audio;
  speakerUrl = url;
  const cleanup = () => {
    if (speaker === audio) stopSpeech();
  };
  audio.onended = cleanup;
  audio.onerror = cleanup;
  audio.play().catch(cleanup);
}
const video = document.createElement("video");
video.muted = true;
new ResizeObserver(() =>
  sky.send("resize", document.querySelector("main").offsetHeight + 32),
).observe(document.querySelector("main"));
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
  $("answer").textContent =
    wording && text === "Listening…"
      ? wording.listening + "…"
      : wording && text === "Done"
        ? wording.done
        : text;
  $("answer").scrollTop = $("answer").scrollHeight;
}
function showReply(text) {
  activityText = "";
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
  while (list.childElementCount > 40) list.firstChild.remove();
  if ($("settings").hidden) list.hidden = false;
  list.scrollTop = list.scrollHeight;
}
function clearTrace() {
  const list = $("trace");
  list.replaceChildren();
  list.hidden = true;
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
    input.focus();
    return;
  }
  const items = await sky.invoke("history");
  renderHistory(items);
  panel.hidden = false;
}
$("historyBtn").onclick = () => toggleHistory().catch(fail);
$("closeHistoryBtn").onclick = () => {
  $("historyPanel").hidden = true;
  input.focus();
};
$("clearHistoryBtn").onclick = async () => {
  const items = await sky.invoke("clearHistory");
  renderHistory(items);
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
    if (voice) sky.send("audio", e.data);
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
    if (!$("settings").hidden) $("back").click();
    else if (!$("historyPanel").hidden) $("closeHistoryBtn").click();
    else sky.send("hide");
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
      input.focus();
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
    case "speak":
      playSpeech(data);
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
input.focus();
