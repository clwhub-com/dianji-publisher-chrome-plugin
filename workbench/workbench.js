// 侧边栏工作台：输入标题 + Markdown、勾选平台、触发发文流水线并实时展示进度

const titleInput = document.getElementById("title");
const markdownInput = document.getElementById("markdown");
const platformsUl = document.getElementById("platforms");
const inspectBtn = document.getElementById("inspect");
const publishBtn = document.getElementById("publish");
const stopBtn = document.getElementById("stop");
const openListsBtn = document.getElementById("openLists");
const testWemdBtn = document.getElementById("testWemd");
const pickFileBtn = document.getElementById("pickFile");
const mdFileInput = document.getElementById("mdFile");
const statusEl = document.getElementById("status");
let currentMode = "publish";

// ---------- 平台勾选列表（默认全选 enabled 的平台） ----------
PLATFORMS.forEach((p) => {
  const li = document.createElement("li");
  li.dataset.id = p.id;
  const label = document.createElement("label");
  label.className = "platform-label";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.value = p.id;
  if (p.enabled) checkbox.checked = true;
  const name = document.createElement("span");
  name.className = "name";
  name.textContent = p.name;
  label.appendChild(checkbox);
  label.appendChild(name);
  const status = document.createElement("span");
  status.className = "status";
  li.appendChild(label);
  li.appendChild(status);
  platformsUl.appendChild(li);
});

// ---------- 草稿持久化（关闭 side panel 后重开可恢复） ----------
const DRAFT_KEY = "draft";
let saveDraftTimer = null;

function getCheckedPlatformIds() {
  return [...platformsUl.querySelectorAll('input[type="checkbox"]:checked')].map((c) => c.value);
}

function saveDraft() {
  clearTimeout(saveDraftTimer);
  saveDraftTimer = null;
  chrome.storage.local
    .set({
      [DRAFT_KEY]: {
        title: titleInput.value,
        markdown: markdownInput.value,
        platformIds: getCheckedPlatformIds()
      }
    })
    .catch(() => {});
}

function scheduleSaveDraft() {
  clearTimeout(saveDraftTimer);
  saveDraftTimer = setTimeout(saveDraft, 300);
}

async function restoreDraft() {
  const data = await chrome.storage.local.get(DRAFT_KEY).catch(() => ({}));
  const draft = data[DRAFT_KEY];
  if (!draft) return;
  if (draft.title) titleInput.value = draft.title;
  if (draft.markdown) markdownInput.value = draft.markdown;
  if (Array.isArray(draft.platformIds)) {
    platformsUl.querySelectorAll('input[type="checkbox"]').forEach((c) => {
      c.checked = draft.platformIds.includes(c.value);
    });
  }
}

async function restorePipelineState() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: "PIPELINE_GET_STATE" }).catch(() => null);
    const state =
      resp?.state || (await chrome.storage.local.get("pipelineState").catch(() => ({}))).pipelineState;
    if (!state) return;
    if (state.mode) currentMode = state.mode;
    if (state.platforms && typeof state.platforms === "object") {
      Object.entries(state.platforms).forEach(([id, info]) => {
        setPlatformStatus(id, info.text || "", info.cls || "");
        if (info.cls === "err" && info.title) {
          const el = getStatusEl(id);
          if (el) el.title = info.title;
        }
      });
    }
    if (state.statusText) setStatus(state.statusText);
    setBusy(Boolean(state.running));
  } catch {}
}

platformsUl.addEventListener("change", (e) => {
  if (e.target && e.target.matches('input[type="checkbox"]')) saveDraft();
});
titleInput.addEventListener("input", scheduleSaveDraft);
restoreDraft();
restorePipelineState();

// ---------- 进度通道（Port 长连接，断线自动重连） ----------
// side panel 打开后 service worker 若在空闲期被回收，Port 会静默断开，
// 导致后续进度推送丢失、界面停在「启动中」。此处断开后自动重连。
let port = null;
function connectProgressPort() {
  try {
    port = chrome.runtime.connect({ name: "pipeline" });
    port.onMessage.addListener(handleProgress);
    port.onDisconnect.addListener(connectProgressPort);
  } catch (err) {
    setTimeout(connectProgressPort, 1000);
  }
}
connectProgressPort();

// ---------- 从本地选择 Markdown 文件 ----------
pickFileBtn.addEventListener("click", () => mdFileInput.click());

mdFileInput.addEventListener("change", async () => {
  const file = mdFileInput.files && mdFileInput.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    clearTimeout(syncTitleTimer);
    syncTitleTimer = null;
    markdownInput.value = text;
    titleInput.value = extractTitleFromMarkdown(text);
    saveDraft();
    setStatus(`已载入文件：${file.name}`);
  } catch (err) {
    setStatus("读取文件失败：" + String(err));
  } finally {
    mdFileInput.value = "";
  }
});

// ---------- Markdown 更新时防抖同步标题（300ms） ----------
let syncTitleTimer = null;

function syncTitleFromMarkdown() {
  clearTimeout(syncTitleTimer);
  syncTitleTimer = null;
  const t = extractTitleFromMarkdown(markdownInput.value);
  if (t) titleInput.value = t;
}

markdownInput.addEventListener("input", () => {
  clearTimeout(syncTitleTimer);
  syncTitleTimer = setTimeout(() => {
    syncTitleFromMarkdown();
    saveDraft();
  }, 300);
});

// ---------- 巡检发文页 ----------
inspectBtn.addEventListener("click", () => {
  const platformIds = getCheckedPlatformIds();
  if (platformIds.length === 0) {
    setStatus("请至少勾选一个平台");
    return;
  }
  currentMode = "inspect";
  setBusy(true);
  resetStatuses();
  const needsWemd = platformIds.some((id) => {
    const p = PLATFORMS.find((x) => x.id === id);
    return p && !p.supportsMarkdown;
  });
  setStatus(needsWemd ? "① 检测 WeMD 剪贴板权限…" : "巡检发文页面能否正常打开…");

  chrome.runtime
    .sendMessage({ type: "PIPELINE_INSPECT", platformIds })
    .then((resp) => {
      if (!resp?.ok) {
        setBusy(false);
        setStatus("巡检失败：" + (resp?.error || "未知错误"));
        return;
      }
      setBusy(false);
      renderResults(resp.result);
    })
    .catch((err) => {
      setBusy(false);
      setStatus("巡检启动失败：" + String(err));
    });
});

// ---------- 发文 ----------
publishBtn.addEventListener("click", () => {
  const markdown = markdownInput.value.trim();
  if (!markdown) {
    setStatus("请先输入 Markdown 内容");
    return;
  }
  const platformIds = getCheckedPlatformIds();
  if (platformIds.length === 0) {
    setStatus("请至少勾选一个平台");
    return;
  }
  if (syncTitleTimer) syncTitleFromMarkdown();
  const title = titleInput.value.trim() || extractTitleFromMarkdown(markdown);

  currentMode = "publish";
  setBusy(true);
  resetStatuses();
  const needsWemd = platformIds.some((id) => {
    const p = PLATFORMS.find((x) => x.id === id);
    return p && !p.supportsMarkdown;
  });
  setStatus(needsWemd ? "① 检测 WeMD 剪贴板权限…" : "② 巡检发文页面能否正常打开…");

  chrome.runtime
    .sendMessage({ type: "PIPELINE_START", markdown, title, platformIds })
    .then((resp) => {
      // 兜底：即使 Port 中途断开、进度推送丢失，也用最终响应把界面落到完成态
      if (resp?.aborted) {
        setBusy(false);
        setStatus("已停止");
        return;
      }
      if (!resp?.ok) {
        setBusy(false);
        setStatus("发文失败：" + (resp?.error || "未知错误"));
        return;
      }
      setBusy(false);
      renderResults(resp.result);
    })
    .catch((err) => {
      setBusy(false);
      setStatus("启动失败：" + String(err));
    });
});

// ---------- 停止 ----------
stopBtn.addEventListener("click", () => {
  stopBtn.disabled = true;
  setStatus("正在停止…");
  chrome.runtime.sendMessage({ type: "PIPELINE_ABORT" }).catch(() => {});
});

// ---------- 获取最新文章链接（打开各平台文章列表页并提取最新文章写入剪贴板） ----------
openListsBtn.addEventListener("click", () => {
  const platformIds = getCheckedPlatformIds();
  if (platformIds.length === 0) {
    setStatus("请至少勾选一个平台");
    return;
  }
  currentMode = "fetchLinks";
  setBusy(true);
  resetStatuses();
  setStatus("正在提取各平台最新文章链接…");

  chrome.runtime
    .sendMessage({ type: "PIPELINE_FETCH_LINKS", platformIds })
    .then(async (resp) => {
      setBusy(false);
      if (!resp?.ok) {
        setStatus("获取失败：" + (resp?.error || "未知错误"));
        return;
      }
      await finishFetchLinks(resp.result);
    })
    .catch((err) => {
      setBusy(false);
      setStatus("获取失败：" + String(err));
    });
});

// ---------- 测试 WeMD 填入与点击复制 ----------
testWemdBtn.addEventListener("click", () => {
  const markdown =
    markdownInput.value.trim() ||
    "# WeMD 复制测试\n\n这是一段用于测试 **WeMD** 复制按钮的 Markdown 内容。";

  currentMode = "testWemd";
  setBusy(true);
  setStatus("正在测试 WeMD 填入与点击复制…");

  chrome.runtime
    .sendMessage({ type: "PIPELINE_TEST_WEMD", markdown })
    .then(async (resp) => {
      setBusy(false);
      if (!resp?.ok) {
        setStatus("❌ WeMD 复制测试失败：" + (resp?.error || "未知错误"));
        return;
      }
      try {
        await copyHtmlToClipboard(resp.html);
        setStatus(`✅ WeMD 复制成功并已写入系统剪贴板（HTML 长度：${resp.htmlLength}）`);
      } catch (err) {
        setStatus(`⚠️ WeMD 复制成功（HTML 长度：${resp.htmlLength}），但写入剪贴板失败：${err?.message || String(err)}`);
      }
    })
    .catch((err) => {
      setBusy(false);
      setStatus("❌ WeMD 测试启动失败：" + String(err));
    });
});

async function finishFetchLinks(results) {
  if (!Array.isArray(results)) return;
  renderResults(results);
  const okItems = results.filter((r) => r.ok && r.url && r.title);
  if (okItems.length === 0) {
    setStatus("未获取到任何文章链接，请确认已登录对应平台");
    return;
  }
  const text = okItems.map((r) => `${r.url} ${r.title}\n`).join("");
  const copied = await copyTextToClipboard(text);
  const failedNames = results.filter((r) => !r.ok).map((r) => r.name || r.platform);
  const suffix = failedNames.length > 0 ? `（未获取：${failedNames.join("、")}）` : "";
  setStatus(
    copied
      ? `✅ 已复制 ${okItems.length} 条最新文章链接到剪贴板，请直接粘贴${suffix}`
      : `已提取 ${okItems.length} 条链接，但写入剪贴板失败，请重试${suffix}`
  );
}

async function copyHtmlToClipboard(html) {
  const tmp = document.createElement("div");
  tmp.innerHTML = html;
  const plainText = tmp.textContent || "";
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/html": new Blob([html], { type: "text/html" }),
      "text/plain": new Blob([plainText], { type: "text/plain" })
    })
  ]);
}

async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document["execCommand"]?.("copy") || false;
    ta.remove();
    return Boolean(ok);
  }
}

// ---------- 进度处理 ----------
function handleProgress(msg) {
  if (msg.type !== "PIPELINE_PROGRESS") return;
  switch (msg.event) {
    case "start":
      break;
    case "wemd":
      if (msg.status === "check") setStatus("① 检测 WeMD 剪贴板权限…");
      else if (msg.status === "start") setStatus("① WeMD 排版中…");
      else if (msg.status === "done") {
        setStatus(currentMode === "inspect" ? "巡检发文页面能否正常打开…" : "② 巡检发文页面能否正常打开…");
      } else {
        setStatus(msg.error || "① WeMD 排版失败");
      }
      break;
    case "open":
      if (msg.status === "start") {
        setPlatformStatus(msg.platformId, "打开中", "busy");
        setStatus("② 巡检发文页面能否正常打开…");
      } else if (msg.status === "done") {
        setPlatformStatus(msg.platformId, "已打开", "");
      } else {
        setPlatformStatus(msg.platformId, "❌ 打开失败", "err");
        setStatus("② 巡检失败：" + (msg.error || ""));
      }
      break;
    case "paste":
      if (msg.status === "start") {
        setPlatformStatus(msg.platformId, "粘贴中", "busy");
        setStatus("③ 发布文章中…");
      } else if (msg.status === "done") {
        setPlatformStatus(msg.platformId, "✅", "ok");
      } else {
        setPlatformStatus(msg.platformId, "❌ 失败", "err");
        setStatus("③ 发布失败：" + (msg.error || ""));
      }
      break;
    case "fetchLink":
      if (msg.status === "start") {
        setPlatformStatus(msg.platformId, "提取中", "busy");
      } else if (msg.status === "done") {
        setPlatformStatus(msg.platformId, "✅", "ok");
      } else if (msg.status === "skip") {
        setPlatformStatus(msg.platformId, "跳过", "");
      } else {
        setPlatformStatus(msg.platformId, "❌ 失败", "err");
      }
      break;
    case "aborted":
      setBusy(false);
      setStatus("已停止");
      break;
    case "done":
      setBusy(false);
      if (currentMode !== "fetchLinks") {
        renderResults(msg.results);
      }
      break;
  }
}

function renderResults(results) {
  if (!Array.isArray(results)) return;
  results.forEach((r) => {
    const el = getStatusEl(r.platform);
    if (!el) return;
    if (r.skipped) {
      el.textContent = "跳过";
      el.className = "status";
      if (r.error) el.title = r.error;
      return;
    }
    el.textContent = r.ok ? "✅" : "❌";
    el.className = "status " + (r.ok ? "ok" : "err");
    if (!r.ok && r.error) el.title = r.error;
  });
  if (currentMode === "fetchLinks") return;
  const okCount = results.filter((r) => r.ok).length;
  if (currentMode === "inspect") {
    setStatus(
      okCount === results.length
        ? "巡检完成：全部可正常打开"
        : `巡检完成：${okCount}/${results.length} 可正常打开`
    );
  } else {
    setStatus(
      okCount === results.length
        ? "④ 发布完成"
        : `④ 发布完成：${okCount}/${results.length} 成功`
    );
  }
}

function getStatusEl(platformId) {
  const li = platformsUl.querySelector(`li[data-id="${platformId}"]`);
  return li ? li.querySelector(".status") : null;
}

function setPlatformStatus(platformId, text, cls) {
  const el = getStatusEl(platformId);
  if (!el) return;
  el.textContent = text;
  el.className = "status" + (cls ? " " + cls : "");
  if (cls !== "err") el.removeAttribute("title");
}

function resetStatuses() {
  platformsUl.querySelectorAll(".status").forEach((el) => {
    el.textContent = "";
    el.className = "status";
    el.removeAttribute("title");
  });
}

function setStatus(text) {
  statusEl.textContent = text;
}

function setBusy(busy) {
  inspectBtn.disabled = busy;
  publishBtn.disabled = busy;
  stopBtn.disabled = !busy;
  openListsBtn.disabled = busy;
  testWemdBtn.disabled = busy;
  pickFileBtn.disabled = busy;
  titleInput.disabled = busy;
  markdownInput.disabled = busy;
  platformsUl.querySelectorAll('input[type="checkbox"]').forEach((c) => (c.disabled = busy));
}
