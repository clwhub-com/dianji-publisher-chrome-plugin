// 侧边栏工作台：输入标题 + Markdown、勾选平台、触发发文流水线并实时展示进度

const titleInput = document.getElementById("title");
const markdownInput = document.getElementById("markdown");
const platformsUl = document.getElementById("platforms");
const publishBtn = document.getElementById("publish");
const pickFileBtn = document.getElementById("pickFile");
const mdFileInput = document.getElementById("mdFile");
const statusEl = document.getElementById("status");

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

function getCheckedPlatformIds() {
  return [...platformsUl.querySelectorAll('input[type="checkbox"]:checked')].map((c) => c.value);
}

function saveDraft() {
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

platformsUl.addEventListener("change", (e) => {
  if (e.target && e.target.matches('input[type="checkbox"]')) saveDraft();
});
titleInput.addEventListener("input", saveDraft);
restoreDraft();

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
    markdownInput.value = text;
    if (!titleInput.value.trim()) {
      titleInput.value = extractTitleFromMarkdown(text);
    }
    saveDraft();
    setStatus(`已载入文件：${file.name}`);
  } catch (err) {
    setStatus("读取文件失败：" + String(err));
  } finally {
    mdFileInput.value = "";
  }
});

// ---------- Markdown 输入时自动补标题（仅当标题为空） ----------
markdownInput.addEventListener("input", () => {
  if (!titleInput.value.trim()) {
    const t = extractTitleFromMarkdown(markdownInput.value);
    if (t) titleInput.value = t;
  }
  saveDraft();
});

// ---------- 发文 ----------
publishBtn.addEventListener("click", () => {
  const markdown = markdownInput.value.trim();
  if (!markdown) {
    setStatus("请先输入 Markdown 内容");
    return;
  }
  const platformIds = [...platformsUl.querySelectorAll('input[type="checkbox"]:checked')].map(
    (c) => c.value
  );
  if (platformIds.length === 0) {
    setStatus("请至少勾选一个平台");
    return;
  }
  const title = titleInput.value.trim() || extractTitleFromMarkdown(markdown);

  setBusy(true);
  resetStatuses();
  const needsWemd = platformIds.some((id) => {
    const p = PLATFORMS.find((x) => x.id === id);
    return p && !p.supportsMarkdown;
  });
  setStatus(needsWemd ? "① WeMD 排版中…" : "② 巡检发文页面能否正常打开…");

  chrome.runtime
    .sendMessage({ type: "PIPELINE_START", markdown, title, platformIds })
    .then((resp) => {
      // 兜底：即使 Port 中途断开、进度推送丢失，也用最终响应把界面落到完成态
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

// ---------- 进度处理 ----------
function handleProgress(msg) {
  if (msg.type !== "PIPELINE_PROGRESS") return;
  switch (msg.event) {
    case "start":
      break;
    case "wemd":
      if (msg.status === "start") setStatus("① WeMD 排版中…");
      else if (msg.status === "done") setStatus("② 巡检发文页面能否正常打开…");
      else setStatus("① WeMD 排版失败，富文本平台将退回纯文本粘贴");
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
    case "done":
      setBusy(false);
      renderResults(msg.results);
      break;
  }
}

function renderResults(results) {
  if (!Array.isArray(results)) return;
  results.forEach((r) => {
    const el = getStatusEl(r.platform);
    if (!el) return;
    el.textContent = r.ok ? "✅" : "❌";
    el.className = "status " + (r.ok ? "ok" : "err");
    if (!r.ok && r.error) el.title = r.error;
  });
  const okCount = results.filter((r) => r.ok).length;
  setStatus(
    okCount === results.length
      ? "④ 发布完成"
      : `④ 发布完成：${okCount}/${results.length} 成功`
  );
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
  publishBtn.disabled = busy;
  pickFileBtn.disabled = busy;
  titleInput.disabled = busy;
  markdownInput.disabled = busy;
  platformsUl.querySelectorAll('input[type="checkbox"]').forEach((c) => (c.disabled = busy));
}

function extractTitleFromMarkdown(markdown) {
  if (!markdown) return "";
  const fmMatch = markdown.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const titleLine = fmMatch[1].match(/^title\s*:\s*(.+)$/m);
    if (titleLine) {
      return titleLine[1].trim().replace(/^["']|["']$/g, "");
    }
  }
  const body = fmMatch ? markdown.slice(fmMatch[0].length) : markdown;
  const h1Match = body.match(/^\s*#\s+(.+)$/m);
  if (h1Match) {
    return h1Match[1].trim().replace(/\s+#+\s*$/, "");
  }
  return "";
}
