// 后台 service worker：流水线调度中枢
// 职责：收到 PIPELINE_START -> WeMD 排版富文本 -> 依次打开平台发文页校验 -> 逐个粘贴

importScripts("config/platforms.js");

const TAB_LOAD_TIMEOUT = TIMING.tabLoadTimeout;
const WECHAT_LOAD_TIMEOUT = TIMING.wechatLoadTimeout;
const TAB_SETTLE_DELAY = TIMING.tabSettleDelay;
const BETWEEN_TABS_DELAY = TIMING.betweenTabsDelay;
const ACTION_STEP_DELAY = TIMING.actionStepDelay;

// 点击扩展图标直接打开侧边栏工作台（Chrome 114+）
if (chrome.sidePanel?.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

// 与侧边栏工作台之间的进度推送通道（Port 长连接）
let pipelinePort = null;
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "pipeline") return;
  pipelinePort = port;
  port.onDisconnect.addListener(() => {
    if (pipelinePort === port) pipelinePort = null;
  });
});

const PIPELINE_STATE_KEY = "pipelineState";
let pipelineState = {
  running: false,
  mode: "publish",
  statusText: "",
  platforms: {}
};

function savePipelineState() {
  chrome.storage.local.set({ [PIPELINE_STATE_KEY]: pipelineState }).catch(() => {});
}

// MV3 service worker 每次启动时，上一次「运行中」的 pipeline 已随 worker 销毁而失效
// （AbortController 与 tab 引用均已丢失）。这里清理 storage 中残留的 running 标记，
// 避免侧边栏重开后误进入 busy 状态、且「停止」按钮无法复位。
chrome.storage.local.get(PIPELINE_STATE_KEY).then((data) => {
  const s = data[PIPELINE_STATE_KEY];
  if (s && s.running) {
    chrome.storage.local
      .set({ [PIPELINE_STATE_KEY]: { running: false, mode: s.mode || "publish", statusText: "", platforms: {} } })
      .catch(() => {});
  }
}).catch(() => {});

function updatePipelineStateFromProgress(payload) {
  switch (payload.event) {
    case "start":
      pipelineState.running = true;
      pipelineState.platforms = {};
      break;
    case "wemd":
      if (payload.status === "check") pipelineState.statusText = "① 检测 WeMD 剪贴板权限…";
      else if (payload.status === "start") pipelineState.statusText = "① WeMD 排版中…";
      else if (payload.status === "done") {
        pipelineState.statusText =
          pipelineState.mode === "inspect" ? "巡检发文页面能否正常打开…" : "② 巡检发文页面能否正常打开…";
      } else {
        pipelineState.statusText = payload.error || "① WeMD 排版失败";
      }
      break;
    case "open":
      if (payload.status === "start") {
        pipelineState.platforms[payload.platformId] = { text: "打开中", cls: "busy" };
        pipelineState.statusText = "② 巡检发文页面能否正常打开…";
      } else if (payload.status === "done") {
        pipelineState.platforms[payload.platformId] = { text: "已打开", cls: "" };
      } else {
        pipelineState.platforms[payload.platformId] = { text: "❌ 打开失败", cls: "err", title: payload.error || "" };
        pipelineState.statusText = "② 巡检失败：" + (payload.error || "");
      }
      break;
    case "paste":
      if (payload.status === "start") {
        pipelineState.platforms[payload.platformId] = { text: "粘贴中", cls: "busy" };
        pipelineState.statusText = "③ 发布文章中…";
      } else if (payload.status === "done") {
        pipelineState.platforms[payload.platformId] = { text: "✅", cls: "ok" };
      } else {
        pipelineState.platforms[payload.platformId] = { text: "❌ 失败", cls: "err", title: payload.error || "" };
        pipelineState.statusText = "③ 发布失败：" + (payload.error || "");
      }
      break;
    case "fetchLink":
      if (payload.status === "start") {
        pipelineState.platforms[payload.platformId] = { text: "提取中", cls: "busy" };
      } else if (payload.status === "done") {
        pipelineState.platforms[payload.platformId] = { text: "✅", cls: "ok" };
      } else if (payload.status === "skip") {
        pipelineState.platforms[payload.platformId] = { text: "跳过", cls: "" };
      } else {
        pipelineState.platforms[payload.platformId] = { text: "❌ 失败", cls: "err" };
      }
      break;
    case "aborted":
      pipelineState.running = false;
      pipelineState.statusText = "已停止";
      break;
    case "done":
      pipelineState.running = false;
      if (Array.isArray(payload.results)) {
        payload.results.forEach((r) => {
          if (r.skipped) {
            pipelineState.platforms[r.platform] = { text: "跳过", cls: "", title: r.error || "" };
          } else {
            pipelineState.platforms[r.platform] = {
              text: r.ok ? "✅" : "❌",
              cls: r.ok ? "ok" : "err",
              title: !r.ok && r.error ? r.error : ""
            };
          }
        });
        const okCount = payload.results.filter((r) => r.ok).length;
        if (pipelineState.mode === "inspect") {
          pipelineState.statusText =
            okCount === payload.results.length
              ? "巡检完成：全部可正常打开"
              : `巡检完成：${okCount}/${payload.results.length} 可正常打开`;
        } else if (pipelineState.mode === "publish") {
          pipelineState.statusText =
            okCount === payload.results.length
              ? "④ 发布完成"
              : `④ 发布完成：${okCount}/${payload.results.length} 成功`;
        }
      }
      break;
  }
  savePipelineState();
}

function emitProgress(payload) {
  updatePipelineStateFromProgress(payload);
  if (pipelinePort) {
    try {
      pipelinePort.postMessage({ type: "PIPELINE_PROGRESS", ...payload });
    } catch {}
  }
}

let activeRunController = null;

class PipelineAbortedError extends Error {
  constructor() {
    super("用户已手动停止");
    this.name = "PipelineAbortedError";
  }
}

function checkAborted() {
  if (activeRunController?.signal.aborted) {
    throw new PipelineAbortedError();
  }
}

function onAbortSignal(cleanup, reject) {
  const signal = activeRunController?.signal;
  if (!signal) return () => {};
  if (signal.aborted) {
    cleanup();
    reject(new PipelineAbortedError());
    return () => {};
  }
  const handler = () => {
    cleanup();
    reject(new PipelineAbortedError());
  };
  signal.addEventListener("abort", handler, { once: true });
  return () => signal.removeEventListener("abort", handler);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const formatErr = (err) => ({
    ok: false,
    aborted: err?.name === "PipelineAbortedError",
    error: err?.message || String(err)
  });

  switch (msg.type) {
    case "PIPELINE_START":
      withKeepAlive(() => runPipelineInner(msg), "publish")
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err) => sendResponse(formatErr(err)));
      return true; // 异步响应
    case "PIPELINE_INSPECT":
      withKeepAlive(() => runInspect(msg), "inspect")
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err) => sendResponse(formatErr(err)));
      return true;
    case "PIPELINE_FETCH_LINKS":
      withKeepAlive(() => runFetchLatestLinks(msg), "fetchLinks")
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err) => sendResponse(formatErr(err)));
      return true;
    case "PIPELINE_TEST_WEMD":
      withKeepAlive(() => runTestWemd(msg), "testWemd")
        .then((result) => sendResponse(result))
        .catch((err) => sendResponse(formatErr(err)));
      return true;
    case "PIPELINE_GET_STATE":
      if (pipelineState.running || pipelineState.statusText || Object.keys(pipelineState.platforms).length > 0) {
        sendResponse({ ok: true, state: pipelineState });
        return false;
      }
      chrome.storage.local
        .get(PIPELINE_STATE_KEY)
        .then((data) => sendResponse({ ok: true, state: data[PIPELINE_STATE_KEY] || pipelineState }))
        .catch(() => sendResponse({ ok: true, state: pipelineState }));
      return true;
    case "PIPELINE_ABORT":
      if (activeRunController && !activeRunController.signal.aborted) {
        activeRunController.abort();
      }
      // 即使没有活跃运行（如插件重载后 activeRunController 已丢失），也强制重置状态并通知 UI，
      // 让「停止」真正生效、清除残留 busy。
      emitProgress({ event: "aborted" });
      sendResponse({ ok: true });
      return false;
    case "PIPELINE_TEST":
      sendResponse({ ok: true, pong: Date.now() });
      return false;
    default:
      return false;
  }
});

async function withKeepAlive(fn, mode = "publish") {
  // MV3 service worker 空闲约 30s 会被 Chrome 杀掉；定期调用扩展 API 保活
  activeRunController = new AbortController();
  pipelineState.mode = mode;
  pipelineState.running = true;
  savePipelineState();
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 15000);
  try {
    return await fn();
  } catch (err) {
    if (err?.name !== "PipelineAbortedError") {
      pipelineState.statusText = (mode === "inspect" ? "巡检失败：" : "失败：") + (err?.message || String(err));
    }
    throw err;
  } finally {
    clearInterval(keepAlive);
    activeRunController = null;
    if (pipelineState.running) {
      pipelineState.running = false;
      savePipelineState();
    }
  }
}

function getEnabledPlatforms(platformIds) {
  return platformIds && platformIds.length > 0
    ? PLATFORMS.filter((p) => platformIds.includes(p.id))
    : PLATFORMS.filter((p) => p.enabled);
}

async function runInspect({ platformIds }) {
  const enabled = getEnabledPlatforms(platformIds);
  console.log("[pipeline] 巡检启动，平台:", enabled.map((p) => p.id).join(", "));
  emitProgress({ event: "start", platforms: enabled.map((p) => ({ id: p.id, name: p.name })) });

  const openRes = await openAndValidatePlatforms(enabled);
  emitProgress({ event: "done", results: openRes.results });
  return openRes.results;
}

async function runTestWemd({ markdown }) {
  const r = await preprocessRichHtml(markdown, () => {
    emitProgress({ event: "wemd", status: "start" });
  });
  if (r.ok && r.html) {
    return { ok: true, html: r.html, htmlLength: r.html.length };
  }
  const errMsg = r?.error || "WeMD 复制失败";
  if (r?.tabId != null) {
    await injectPageError(r.tabId, "WeMD", errMsg);
  }
  return { ok: false, error: errMsg };
}

async function runFetchLatestLinks({ platformIds }) {
  const enabled = getEnabledPlatforms(platformIds);
  const results = [];

  for (const platform of enabled) {
    if (!platform.articleListUrl || !platform.articleSelector) {
      emitProgress({ event: "fetchLink", platformId: platform.id, status: "skip" });
      results.push({ platform: platform.id, name: platform.name, ok: false, skipped: true, error: "暂不支持" });
      continue;
    }

    emitProgress({ event: "fetchLink", platformId: platform.id, status: "start" });
    try {
      const tab = await chrome.tabs.create({ url: platform.articleListUrl, active: true });
      await activateTab(tab.id);
      if (platform.id === "wechat") {
        await waitForTabComplete(tab.id, platform, "token=", WECHAT_LOAD_TIMEOUT);
      } else {
        await waitForTabComplete(tab.id, platform);
      }

      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: async ({ urlSelector, titleSelector, stripQuery }) => {
          const deadline = Date.now() + 10000;
          while (Date.now() < deadline) {
            const urlEl = document.querySelector(urlSelector);
            const titleEl = document.querySelector(titleSelector);
            const rawUrl = (urlEl?.href || urlEl?.getAttribute("href") || "").trim();
            const rawTitle = (titleEl?.innerText || titleEl?.textContent || "").trim().replace(/\s+/g, " ");
            if (rawUrl && rawTitle) {
              urlEl.style.border = "2px solid red";
              urlEl.style.backgroundColor = "rgba(255, 0, 0, 0.6)";
              urlEl.scrollIntoView({ block: "center", inline: "nearest" });
              const finalUrl = stripQuery ? rawUrl.split("?")[0] : rawUrl;
              return { ok: true, url: finalUrl, title: rawTitle };
            }
            await new Promise((r) => setTimeout(r, 400));
          }
          return { ok: false, error: "未找到最新文章元素（可能未登录或列表为空）" };
        },
        args: [
          {
            urlSelector: platform.articleSelector.url,
            titleSelector: platform.articleSelector.title,
            stripQuery: Boolean(platform.articleSelector.stripQuery)
          }
        ]
      });

      if (result?.ok) {
        emitProgress({ event: "fetchLink", platformId: platform.id, status: "done" });
        results.push({ platform: platform.id, name: platform.name, ok: true, url: result.url, title: result.title });
      } else {
        const errMsg = result?.error || "提取失败";
        emitProgress({ event: "fetchLink", platformId: platform.id, status: "error", error: errMsg });
        results.push({ platform: platform.id, name: platform.name, ok: false, error: errMsg });
      }
    } catch (err) {
      const errMsg = err?.message || String(err);
      emitProgress({ event: "fetchLink", platformId: platform.id, status: "error", error: errMsg });
      results.push({ platform: platform.id, name: platform.name, ok: false, error: errMsg });
    }
    await sleep(BETWEEN_TABS_DELAY);
  }

  emitProgress({ event: "done", results });
  return results;
}

async function runPipelineInner({ markdown, title, platformIds }) {
  const resolvedTitle = title || extractTitleFromMarkdown(markdown);
  const enabled = getEnabledPlatforms(platformIds);
  console.log("[pipeline] 启动，平台:", enabled.map((p) => p.id).join(", "));
  emitProgress({ event: "start", platforms: enabled.map((p) => ({ id: p.id, name: p.name })) });

  // 预处理（源文章复制 Markdown 副本后、打开各平台之前）：
  // 不支持 Markdown 的富文本平台（公众号、知乎、搜狐、百家号、头条、抖音）必须使用内联样式 HTML
  let richHtml = null;
  if (enabled.some((p) => !p.supportsMarkdown)) {
    emitProgress({ event: "wemd", status: "start" });
    const r = await preprocessRichHtml(markdown);
    if (r.ok && r.html) {
      richHtml = r.html;
      console.log("[pipeline] WeMD 排版成功，HTML 长度:", r.html.length);
      emitProgress({ event: "wemd", status: "done" });
    } else {
      const errMsg = r?.error || "WeMD 排版失败";
      emitProgress({ event: "wemd", status: "error", error: errMsg });
      if (r?.tabId != null) {
        await injectPageError(r.tabId, "WeMD", errMsg);
      }
      throw new Error(errMsg);
    }
  }

  // 第一阶段：依次打开所有支持的平台发文页面（加载失败最多重试 2 次），校验发文 URL
  const openRes = await openAndValidatePlatforms(enabled);
  if (!openRes.ok) {
    emitProgress({ event: "done", results: openRes.results });
    return openRes.results; // 停在出错的 tab 上，让用户处理后重新开始
  }
  const results = [];
  const openedTargets = openRes.openedTargets;

  // 第二阶段：逐个激活平台 tab，使用已保存的 Markdown 或内联样式 HTML 副本粘贴
  let lastActivatedTabId = null;
  for (const { platform, tab } of openedTargets) {
    checkAborted();
    try {
      const pasteHtml = !platform.supportsMarkdown ? richHtml : undefined;

      emitProgress({ event: "paste", platformId: platform.id, status: "start" });
      await activateTab(tab.id);
      lastActivatedTabId = tab.id;
      await sleep(ACTION_STEP_DELAY);

      const maxAttempts = platform.id === "wechat" ? 8 : 5;
      const retryDelay = platform.id === "wechat" ? 1500 : 2000;
      let resp = null;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        checkAborted();
        resp = await chrome.tabs.sendMessage(tab.id, {
          type: "PIPELINE_PASTE",
          markdown,
          title: resolvedTitle,
          titleMaxLength: platform.titleMaxLength,
          html: pasteHtml
        }).catch((err) => ({ ok: false, retry: true, error: String(err) }));
        if (!resp?.retry) break;
        await sleep(retryDelay);
      }

      console.log(`[pipeline] ${platform.name} 粘贴结果:`, resp);
      if (!resp?.ok) {
        const errMsg = resp?.error || "粘贴失败";
        emitProgress({ event: "paste", platformId: platform.id, status: "error", error: errMsg });
        await injectPageError(tab.id, platform.name, errMsg);
        results.push({ platform: platform.id, ok: false, error: errMsg, detail: resp });
        emitProgress({ event: "done", results });
        return results; // 粘贴失败立即中止，停在出错的平台 tab 上
      }
      emitProgress({ event: "paste", platformId: platform.id, status: "done" });
      results.push({ platform: platform.id, ok: true, detail: resp });

      await chrome.tabs.update(tab.id, { active: true });
      await sleep(BETWEEN_TABS_DELAY);
    } catch (err) {
      if (err?.name === "PipelineAbortedError") throw err;
      const errMsg = err?.message || String(err);
      console.log(`[pipeline] ${platform.name} 粘贴失败:`, errMsg);
      emitProgress({ event: "paste", platformId: platform.id, status: "error", error: errMsg });
      await injectPageError(tab.id, platform.name, errMsg);
      results.push({ platform: platform.id, ok: false, error: errMsg });
      emitProgress({ event: "done", results });
      return results;
    }
  }

  // 所有已启用平台均粘贴成功时，在最后激活的页面注入成功提示
  if (lastActivatedTabId != null && results.length === enabled.length && results.every((r) => r.ok)) {
    const names = enabled.map((p) => p.name).join("、");
    await injectPageSuccess(lastActivatedTabId, names, "所有平台均已完成标题与正文粘贴。");
  }

  console.log("[pipeline] 全部完成:", results);
  emitProgress({ event: "done", results });
  return results;
}

async function openAndValidatePlatforms(enabled) {
  const results = [];
  const openedTargets = [];
  const MAX_OPEN_RETRIES = 2;

  for (const platform of enabled) {
    checkAborted();
    let currentTabId = null;
    const onTabRef = (id) => {
      currentTabId = id;
    };
    emitProgress({ event: "open", platformId: platform.id, status: "start" });
    try {
      const landed = await openPlatformWithRetry(platform, onTabRef, MAX_OPEN_RETRIES);
      const requiredPerms = getRequiredSitePermissions(platform);
      if (requiredPerms.length > 0) {
        const permResp = await verifySitePermissions(landed.id, platform.name, requiredPerms);
        if (!permResp?.ok) {
          const errMsg = permResp?.error || `${platform.name} 网站权限检测失败`;
          emitProgress({ event: "open", platformId: platform.id, status: "error", error: errMsg });
          await injectPageError(landed.id, platform.name, errMsg);
          if (permResp?.shouldPrompt) {
            triggerSitePermissionPrompt(landed.id, requiredPerms);
          }
          results.push({ platform: platform.id, ok: false, error: errMsg });
          return { ok: false, openedTargets, results };
        }
      }
      openedTargets.push({ platform, tab: landed });
      results.push({ platform: platform.id, ok: true });
      emitProgress({ event: "open", platformId: platform.id, status: "done" });
      await sleep(BETWEEN_TABS_DELAY);
    } catch (err) {
      if (err?.name === "PipelineAbortedError") throw err;
      const errMsg = err?.message || String(err);
      console.log(`[pipeline] ${platform.name} 打开发文页失败:`, errMsg);
      emitProgress({ event: "open", platformId: platform.id, status: "error", error: errMsg });
      await injectPageError(currentTabId, platform.name, errMsg);
      results.push({ platform: platform.id, ok: false, error: errMsg });
      return { ok: false, openedTargets, results };
    }
  }
  return { ok: true, openedTargets, results };
}

// ==================== 页面提示条注入 ====================

function injectPageSuccess(tabId, platformsText, message) {
  return injectPageBanner(tabId, {
    kind: "success",
    msgType: "PIPELINE_SUCCESS",
    payload: { platforms: platformsText, message },
    titleText: `✅ ${platformsText || "全部平台"} 粘贴成功`,
    detailText: message || "所有已启用平台均已完成标题与正文粘贴。"
  });
}

function injectPageError(tabId, platformName, errorMsg) {
  return injectPageBanner(tabId, {
    kind: "error",
    msgType: "PIPELINE_ERROR",
    payload: { platform: platformName, error: errorMsg },
    titleText: `❌ ${platformName || "发布流水线"} 加载/发布失败`,
    detailText: errorMsg || "未知错误"
  });
}

async function injectPageBanner(tabId, { kind, msgType, payload, titleText, detailText }) {
  if (tabId == null) return;
  try {
    await activateTab(tabId).catch(() => {});
    const resp = await chrome.tabs
      .sendMessage(tabId, { type: msgType, ...payload })
      .catch(() => null);
    if (resp?.ok) return;

    // 兜底：若页面尚未触发 document_idle（例如加载超时），通过 scripting API 直接注入
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (isSuccess, headText, bodyText) => {
        const existing = document.getElementById("pomo-pipeline-banner");
        if (existing) existing.remove();
        const banner = document.createElement("div");
        banner.id = "pomo-pipeline-banner";
        Object.assign(banner.style, {
          position: "fixed",
          top: "16px",
          right: "16px",
          zIndex: "2147483647",
          maxWidth: "420px",
          padding: "12px 16px",
          borderRadius: "10px",
          background: isSuccess ? "#dcfce7" : "#fee2e2",
          border: isSuccess ? "1px solid #22c55e" : "1px solid #ef4444",
          color: isSuccess ? "#166534" : "#991b1b",
          fontSize: "13px",
          lineHeight: "1.5",
          fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif',
          boxShadow: "0 6px 20px rgba(0, 0, 0, 0.18)"
        });
        const header = document.createElement("div");
        Object.assign(header.style, {
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontWeight: "600",
          marginBottom: "4px"
        });
        const titleSpan = document.createElement("span");
        titleSpan.textContent = headText;
        const closeBtn = document.createElement("span");
        closeBtn.textContent = "✕";
        Object.assign(closeBtn.style, { cursor: "pointer", marginLeft: "12px", fontWeight: "700" });
        closeBtn.onclick = () => banner.remove();
        header.appendChild(titleSpan);
        header.appendChild(closeBtn);
        const body = document.createElement("div");
        body.style.wordBreak = "break-all";
        body.textContent = bodyText;
        banner.appendChild(header);
        banner.appendChild(body);
        (document.body || document.documentElement).appendChild(banner);
      },
      args: [kind === "success", titleText, detailText]
    });
  } catch (err) {
    console.warn("[pipeline] 注入页面提示失败:", err);
  }
}

// ==================== 平台打开与 URL 校验 ====================

async function openPlatformWithRetry(platform, onTabRef, maxRetries = 2) {
  let lastErr = null;
  let lastTabId = null;
  const trackTab = (id) => {
    lastTabId = id;
    onTabRef?.(id);
  };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (attempt > 0) {
        console.log(`[pipeline] ${platform.name} 第 ${attempt} 次重试打开发文页...`);
        await sleep(1000);
      }
      let tab;
      if (platform.id === "wechat") {
        tab = await openWechatEditorTab(platform, trackTab);
        await sleep(1500);
      } else {
        tab = await openPlatformTab(platform, trackTab);
        await sleep(TAB_SETTLE_DELAY);
      }

      const landed = await chrome.tabs.get(tab.id);
      if (!isValidEditorUrl(platform, landed.url)) {
        throw new Error(
          `未进入正确的发文页面（可能未登录或发生了跳转），请先处理后回到文章页重新开始。当前 URL: ${landed.url || "未知"}`
        );
      }
      return landed;
    } catch (err) {
      lastErr = err;
      const errMsg = err?.message || String(err);
      if (errMsg.includes("未进入正确的发文页面") || errMsg.includes("登录态已过期")) {
        throw err;
      }
      if (attempt < maxRetries && platform.id === "wechat" && lastTabId != null) {
        await forceCloseTab(lastTabId);
        lastTabId = null;
      }
    }
  }
  throw lastErr;
}

function isValidEditorUrl(platform, url) {
  if (!url) return false;
  if (platform.id === "wechat") {
    return url.includes("appmsg") && /[?&]token=[^&#]+/.test(url);
  }
  const patterns = Array.isArray(platform.matchUrl)
    ? platform.matchUrl
    : [platform.matchUrl || platform.url];
  return patterns.some((p) => {
    const regex = p.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
    return new RegExp(`^${regex}$`).test(url);
  });
}

// 静默关闭 tab：tabs.remove 关闭「有未保存内容」的 tab 时仍会触发 beforeunload 确认框，
// 因此先注入脚本剥离页面的 beforeunload 处理，再关闭，实现真正无弹框的强制关闭。
async function forceCloseTab(tabId) {
  if (tabId == null) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        window.onbeforeunload = null;
        if (document.body) document.body.onbeforeunload = null;
        // 捕获阶段拦截，阻止页面自身（bubble / onbeforeunload）的 beforeunload 处理器弹出确认框
        window.addEventListener(
          "beforeunload",
          (e) => {
            e.stopImmediatePropagation();
          },
          true
        );
      }
    });
  } catch {
    // 注入失败（如页面已销毁 / 不可注入）时退化为普通关闭
  }
  await chrome.tabs.remove(tabId).catch(() => {});
}

async function openPlatformTab(platform, onTabRef) {
  const existing = await chrome.tabs.query({ url: platform.matchUrl });

  // 打开新 tab 前，先强制关闭已存在的平台 tab（避免复用脏页面）
  if (existing.length > 0) {
    await Promise.all(existing.map((t) => forceCloseTab(t.id)));
  }

  const tab = await chrome.tabs.create({ url: platform.url, active: true });
  onTabRef?.(tab.id);
  await waitForTabComplete(tab.id, platform);
  return tab;
}

async function activateTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  await chrome.tabs.update(tabId, { active: true });
  if (tab.windowId != null) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
}

// ==================== 微信公众号专用 ====================

function wechatEditorUrl(token) {
  return (
    "https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2" +
    `&action=edit&isNew=1&type=77&createType=0&token=${token}&lang=zh_CN`
  );
}

async function openWechatEditorTab(platform, onTabRef) {
  const mpTabs = await chrome.tabs.query({ url: platform.matchUrl });
  let cachedToken = null;
  for (const t of mpTabs) {
    const m = (t.url || "").match(/[?&]token=([^&#]+)/);
    if (m) {
      cachedToken = m[1];
      break;
    }
  }

  // 打开新编辑 tab 前，先强制关闭所有已存在的公众号 tab（无弹框）
  if (mpTabs.length > 0) {
    await Promise.all(mpTabs.map((t) => forceCloseTab(t.id)));
  }

  if (cachedToken) {
    console.log("[pipeline] 提取到公众号 token，在新 tab 打开编辑页:", cachedToken);
    return await openWechatEditorInNewTab(cachedToken, platform, onTabRef);
  }

  console.log("[pipeline] 无带 token 的公众号 tab，先开首页拿 token");
  const homeTab = await chrome.tabs.create({ url: "https://mp.weixin.qq.com/", active: true });
  onTabRef?.(homeTab.id);
  await activateTab(homeTab.id);
  const token = await waitForTabToken(homeTab.id, platform, WECHAT_LOAD_TIMEOUT);

  const editorTab = await openWechatEditorInNewTab(token, platform, onTabRef);
  await chrome.tabs.remove(homeTab.id).catch(() => {});
  return editorTab;
}

function waitForTabToken(tabId, platform, timeout = WECHAT_LOAD_TIMEOUT) {
  return new Promise((resolve, reject) => {
    let lastUrl = "";
    let lastStatus = "";
    let unsubAbort = () => {};
    const pollTimer = setInterval(check, 1000);
    const timeoutTimer = setTimeout(() => {
      cleanup();
      reject(new Error(`${platform.name} 首页等待 token 超时 (url=${lastUrl}, status=${lastStatus})`));
    }, timeout);

    function cleanup() {
      clearInterval(pollTimer);
      clearTimeout(timeoutTimer);
      chrome.tabs.onUpdated.removeListener(listener);
      unsubAbort();
    }

    async function check() {
      try {
        const t = await chrome.tabs.get(tabId);
        lastUrl = t.url || "";
        lastStatus = t.status || "";
        const m = lastUrl.match(/[?&]token=([^&#]+)/);
        if (m) {
          cleanup();
          resolve(m[1]);
        }
      } catch {}
    }

    function listener(updatedTabId) {
      if (updatedTabId !== tabId) return;
      check();
    }

    unsubAbort = onAbortSignal(cleanup, reject);
    chrome.tabs.onUpdated.addListener(listener);
    check();
  });
}

async function openWechatEditorInNewTab(token, platform, onTabRef) {
  const tab = await chrome.tabs.create({ url: wechatEditorUrl(token), active: true });
  onTabRef?.(tab.id);
  await activateTab(tab.id);
  await waitForWechatEditorReady(tab.id, platform);
  const landed = await chrome.tabs.get(tab.id);
  if ((landed.url || "").includes("appmsg") && /[?&]token=[^&#]+/.test(landed.url || "")) {
    return landed;
  }
  throw new Error(`公众号登录态已过期，请先在打开的页面扫码登录 (当前URL: ${landed.url || ""})`);
}

function waitForWechatEditorReady(tabId, platform) {
  return new Promise((resolve, reject) => {
    let settleTimer = null;
    let loadingGraceTimer = null;
    let lastUrl = "";
    let lastStatus = "";
    let unsubAbort = () => {};

    const pollTimer = setInterval(check, 1500);
    const timeoutTimer = setTimeout(() => {
      cleanup();
      reject(new Error(`${platform.name} 编辑页加载超时 (url=${lastUrl}, status=${lastStatus})`));
    }, WECHAT_LOAD_TIMEOUT);

    function cleanup() {
      clearInterval(pollTimer);
      clearTimeout(timeoutTimer);
      if (settleTimer) clearTimeout(settleTimer);
      if (loadingGraceTimer) clearTimeout(loadingGraceTimer);
      chrome.tabs.onUpdated.removeListener(listener);
      unsubAbort();
    }

    async function check() {
      try {
        const t = await chrome.tabs.get(tabId);
        lastUrl = t.url || "";
        lastStatus = t.status || "";
        const isEditorUrl = lastUrl.includes("appmsg") && /[?&]token=[^&#]+/.test(lastUrl);

        if (lastStatus !== "complete") {
          if (settleTimer) {
            clearTimeout(settleTimer);
            settleTimer = null;
          }
          if (isEditorUrl && !loadingGraceTimer) {
            loadingGraceTimer = setTimeout(() => {
              cleanup();
              resolve();
            }, 12000);
          }
          return;
        }

        if (isEditorUrl) {
          cleanup();
          resolve();
          return;
        }

        if (!settleTimer) {
          settleTimer = setTimeout(() => {
            cleanup();
            resolve();
          }, 2000);
        }
      } catch {}
    }

    function listener(updatedTabId) {
      if (updatedTabId !== tabId) return;
      check();
    }
    unsubAbort = onAbortSignal(cleanup, reject);
    chrome.tabs.onUpdated.addListener(listener);
    check();
  });
}

// ==================== 网站权限检测 & WeMD 排版预处理 ====================

function getRequiredSitePermissions(platform) {
  // 公众号走合成 paste/innerHTML，Markdown 平台走纯文本插入；其余富文本平台会调用 navigator.clipboard.write
  if (!platform.supportsMarkdown && platform.id !== "wechat") {
    return ["clipboard-write"];
  }
  return [];
}

async function verifySitePermissions(tabId, siteName, permissions) {
  let resp = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    resp = await chrome.tabs
      .sendMessage(tabId, { type: "CHECK_SITE_PERMISSIONS", siteName, permissions })
      .catch((err) => ({ ok: false, retry: true, error: String(err) }));
    if (!resp?.retry) break;
    await sleep(500);
  }
  return resp || { ok: false, error: `${siteName} 权限检测无响应` };
}

function triggerSitePermissionPrompt(tabId, permissions = ["clipboard-read"]) {
  if (tabId == null) return;
  chrome.scripting
    .executeScript({
      target: { tabId },
      world: "MAIN",
      func: (perms) => {
        try {
          if (perms.includes("clipboard-read")) {
            if (navigator.clipboard?.read) {
              navigator.clipboard.read().catch(() => {});
            } else if (navigator.clipboard?.readText) {
              navigator.clipboard.readText().catch(() => {});
            }
          } else if (perms.includes("clipboard-write")) {
            navigator.clipboard?.writeText?.("").catch(() => {});
          }
        } catch {}
      },
      args: [permissions]
    })
    .catch((err) => console.warn("[pipeline] 触发网站授权弹窗失败:", err));
}

async function installWemdClipboardHook(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: "MAIN",
    func: () => {
      window.__pomo_wemd_captured_html__ = null;
      if (window.__pomo_wemd_hook_installed__) return;
      window.__pomo_wemd_hook_installed__ = true;

      const saveHtml = (html) => {
        if (typeof html === "string" && html.trim()) {
          window.__pomo_wemd_captured_html__ = html;
        }
      };

      // 1) 拦截 navigator.clipboard.write
      if (navigator.clipboard && typeof navigator.clipboard.write === "function") {
        const origWrite = navigator.clipboard.write.bind(navigator.clipboard);
        const wrappedWrite = async (items) => {
          try {
            for (const item of items || []) {
              if (item?.types?.includes("text/html")) {
                const blob = await item.getType("text/html");
                saveHtml(await blob.text());
              }
            }
          } catch {}
          try {
            return await origWrite(items);
          } catch {
            // 即使页面未聚焦或剪贴板写入被拒，只要已截获 HTML 就让页面逻辑正常完成
            return undefined;
          }
        };
        try {
          Object.defineProperty(navigator.clipboard, "write", {
            value: wrappedWrite,
            configurable: true,
            writable: true
          });
        } catch {
          navigator.clipboard.write = wrappedWrite;
        }
      }

      // 2) 拦截 execCommand("copy") / copy 事件与 DataTransfer.setData
      const origSetData = DataTransfer.prototype.setData;
      DataTransfer.prototype.setData = function (format, data) {
        if (String(format).toLowerCase() === "text/html") {
          saveHtml(data);
        }
        return origSetData.call(this, format, data);
      };

      document.addEventListener(
        "copy",
        (e) => {
          try {
            const html = e.clipboardData?.getData("text/html");
            saveHtml(html);
          } catch {}
        },
        false
      );
    }
  });
}

async function readCapturedWemdHtml(tabId, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    checkAborted();
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => window.__pomo_wemd_captured_html__ || null
    });
    if (result) return result;
    await sleep(150);
  }
  return null;
}

async function preprocessRichHtml(markdown, onStart) {
  const tab = await openWemdTab();
  await sleep(TAB_SETTLE_DELAY);

  await activateTab(tab.id);
  await sleep(ACTION_STEP_DELAY);

  onStart?.();
  try {
    await installWemdClipboardHook(tab.id);
    let resp = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      checkAborted();
      resp = await chrome.tabs
        .sendMessage(tab.id, { type: "WEMD_FILL", markdown })
        .catch((err) => ({ ok: false, retry: true, error: String(err) }));
      if (!resp?.retry) break;
      await sleep(500);
    }
    if (!resp?.ok) {
      return { ok: false, tabId: tab.id, error: resp?.error || "wemd 无响应" };
    }
    const html = await readCapturedWemdHtml(tab.id);
    if (!html) {
      return { ok: false, tabId: tab.id, error: "未捕获到 WeMD 复制的 HTML（复制按钮可能未触发写入）" };
    }
    await sleep(ACTION_STEP_DELAY);
    await chrome.tabs.remove(tab.id).catch(() => {});
    return { ok: true, html };
  } catch (err) {
    if (err?.name === "PipelineAbortedError") throw err;
    return { ok: false, tabId: tab.id, error: String(err) };
  }
}

async function openWemdTab() {
  const existing = await chrome.tabs.query({ url: WEMD.matchUrl });
  if (existing.length > 0) {
    await Promise.all(existing.map((t) => chrome.tabs.remove(t.id).catch(() => {})));
  }
  const tab = await chrome.tabs.create({ url: WEMD.url, active: true });
  await waitForTabComplete(tab.id, { name: "WeMD" });
  return tab;
}

// ==================== Tab 加载等待工具 ====================

function navigateAndWait(tabId, updateProperties, platform, urlIncludes, timeout = TAB_LOAD_TIMEOUT) {
  return waitAfterAction(
    tabId,
    () => chrome.tabs.update(tabId, updateProperties),
    platform,
    urlIncludes,
    timeout
  );
}

function reloadAndWait(tabId, platform, urlIncludes, timeout = TAB_LOAD_TIMEOUT) {
  return waitAfterAction(
    tabId,
    () => chrome.tabs.reload(tabId),
    platform,
    urlIncludes,
    timeout
  );
}

function waitAfterAction(tabId, actionFn, platform, urlIncludes, timeout = TAB_LOAD_TIMEOUT) {
  return new Promise((resolve, reject) => {
    let sawLoading = false;
    let unsubAbort = () => {};
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`${platform.name} 页面加载超时`));
    }, timeout);

    function cleanup() {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      unsubAbort();
    }

    async function maybeResolve() {
      if (!sawLoading) return;
      try {
        const t = await chrome.tabs.get(tabId);
        if (t.status === "complete" && (!urlIncludes || (t.url || "").includes(urlIncludes))) {
          cleanup();
          resolve();
        }
      } catch {}
    }

    function listener(updatedTabId, changeInfo) {
      if (updatedTabId !== tabId) return;
      if (changeInfo.status === "loading" || changeInfo.url) {
        sawLoading = true;
      }
      if (changeInfo.status === "complete") {
        maybeResolve();
      }
    }

    unsubAbort = onAbortSignal(cleanup, reject);
    chrome.tabs.onUpdated.addListener(listener);
    Promise.resolve()
      .then(actionFn)
      .then(() => maybeResolve())
      .catch((err) => {
        cleanup();
        reject(err);
      });
  });
}

function waitForTabComplete(tabId, platform, urlIncludes, timeout = TAB_LOAD_TIMEOUT) {
  return new Promise((resolve, reject) => {
    let unsubAbort = () => {};
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`${platform.name} 页面加载超时`));
    }, timeout);

    function cleanup() {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      unsubAbort();
    }

    async function satisfied() {
      const t = await chrome.tabs.get(tabId);
      return t.status === "complete" && (!urlIncludes || (t.url || "").includes(urlIncludes));
    }

    async function maybeResolve() {
      try {
        if (await satisfied()) {
          cleanup();
          resolve();
        }
      } catch {}
    }

    function listener(updatedTabId) {
      if (updatedTabId !== tabId) return;
      maybeResolve();
    }
    unsubAbort = onAbortSignal(cleanup, reject);
    chrome.tabs.onUpdated.addListener(listener);
    maybeResolve();
  });
}

function sleep(ms) {
  checkAborted();
  return new Promise((resolve, reject) => {
    const signal = activeRunController?.signal;
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new PipelineAbortedError());
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
