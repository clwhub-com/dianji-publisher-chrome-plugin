// 后台 service worker：流水线调度中枢
// 职责：收到 PIPELINE_START -> 依次打开平台页 -> 等 tab 加载 -> 发粘贴指令

// 注意：MV3 service worker 引入共享配置可用 importScripts("config/platforms.js")，
//      骨架阶段先内置一份精简配置，后续与 config/platforms.js 合并统一。

const PLATFORMS = [
  { id: "juejin", name: "掘金", url: "https://juejin.cn/editor/drafts/new", matchUrl: "https://juejin.cn/editor/drafts/*", supportsMarkdown: true, enabled: true },
  { id: "zhihu", name: "知乎专栏", url: "https://zhuanlan.zhihu.com/write", matchUrl: "https://zhuanlan.zhihu.com/write*", supportsMarkdown: false, enabled: true },
  { id: "cnblogs", name: "博客园", url: "https://i.cnblogs.com/posts/edit", matchUrl: "https://i.cnblogs.com/posts/edit*", supportsMarkdown: true, enabled: true },
  { id: "sohu", name: "搜狐号", url: "https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle", matchUrl: "https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle*", supportsMarkdown: false, enabled: true },
  { id: "baijiahao", name: "百家号", url: "https://baijiahao.baidu.com/builder/rc/edit?type=news", matchUrl: "https://baijiahao.baidu.com/builder/rc/edit*", supportsMarkdown: false, enabled: true },
  // 微信公众号：编辑页 URL 需要动态 token，先开首页由 content script 取 token 再跳转，
  // 流程为两段式（deferred），见 runPipeline 中的二次等待逻辑
  { id: "wechat", name: "微信公众号", url: "https://mp.weixin.qq.com/", matchUrl: "https://mp.weixin.qq.com/*", supportsMarkdown: false, enabled: true }
];

// WeMD 排版器（公众号前置步骤）：填入 markdown -> 点「复制到公众号」-> 剪贴板得到带样式 HTML
const WEMD = { url: "https://edit.wemd.app/", matchUrl: "https://edit.wemd.app/*" };

const TAB_LOAD_TIMEOUT = 20000;
const TAB_SETTLE_DELAY = 1500;
const BETWEEN_TABS_DELAY = 500;
const ACTION_STEP_DELAY = 100;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.type) {
    case "PIPELINE_START":
      runPipeline(msg)
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true; // 异步响应
    case "PIPELINE_TEST":
      sendResponse({ ok: true, pong: Date.now() });
      return false;
    default:
      return false;
  }
});

async function runPipeline(args) {
  // MV3 service worker 空闲约 30s 会被 Chrome 杀掉；流水线各阶段之间有等待空窗
  //（如公众号 root->home 的慢速重定向），必须定期调用扩展 API 保活，
  // 否则后台进程中途死亡，流程"静默停止"在某个页面上
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo().catch(() => {}), 15000);
  try {
    return await runPipelineInner(args);
  } finally {
    clearInterval(keepAlive);
  }
}

async function runPipelineInner({ markdown, title }) {
  const enabled = PLATFORMS.filter((p) => p.enabled);
  console.log("[pipeline] 启动，平台:", enabled.map((p) => p.id).join(", "));

  // 预处理（源文章复制 Markdown 副本后、打开各平台之前）：
  // 不支持 Markdown 的富文本平台（公众号、知乎等）需要内联样式 HTML，打开 WeMD 复制后关闭 WeMD 标签页
  let wechatHtml = null;
  if (enabled.some((p) => !p.supportsMarkdown)) {
    try {
      const r = await preprocessWechatHtml(markdown);
      if (r.ok && r.html) {
        wechatHtml = r.html;
        console.log("[pipeline] WeMD 排版成功，HTML 长度:", r.html.length);
      } else {
        console.warn("[pipeline] WeMD 排版失败，富文本平台将退回纯文本粘贴:", r?.error);
      }
    } catch (err) {
      console.warn("[pipeline] WeMD 预处理异常:", err);
    }
  }

  const results = [];
  const openedTargets = [];

  // 第一阶段：一个一个打开所有支持的平台发文页面（网络慢加载失败时最多重试 2 次），
  // 校验是否为正确的发文 URL；若最终失败或未进入正确发文页，则激活对应 tab、注入错误提示并中止流程
  const MAX_OPEN_RETRIES = 2;
  for (const platform of enabled) {
    let currentTabId = null;
    const onTabRef = (id) => {
      currentTabId = id;
    };
    try {
      const landed = await openPlatformWithRetry(platform, onTabRef, MAX_OPEN_RETRIES);
      openedTargets.push({ platform, tab: landed });
      await sleep(BETWEEN_TABS_DELAY);
    } catch (err) {
      const errMsg = err?.message || String(err);
      console.log(`[pipeline] ${platform.name} 打开发文页失败:`, errMsg);
      await injectPageError(currentTabId, platform.name, errMsg);
      results.push({ platform: platform.id, ok: false, error: errMsg });
      return results; // 停在出错的 tab 上，让用户处理后重新开始
    }
  }

  // 第二阶段：一个一个激活平台 tab，直接用已保存的 Markdown 或内联样式 HTML 副本粘贴
  let lastActivatedTabId = null;
  for (const { platform, tab } of openedTargets) {
    try {
      const pasteHtml = !platform.supportsMarkdown ? wechatHtml : undefined;

      // 粘贴前必须切到该平台 tab（编辑器渲染/焦点依赖前台）
      await activateTab(tab.id);
      lastActivatedTabId = tab.id;
      await sleep(ACTION_STEP_DELAY);

      // 粘贴：编辑器未就绪时 content script 返回 retry，公众号最多重试 8 次
      const maxAttempts = platform.id === "wechat" ? 8 : 5;
      const retryDelay = platform.id === "wechat" ? 1500 : 2000;
      let resp = null;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        resp = await chrome.tabs.sendMessage(tab.id, {
          type: "PIPELINE_PASTE",
          markdown,
          title,
          html: pasteHtml
        }).catch((err) => ({ ok: false, retry: true, error: String(err) }));
        if (!resp?.retry) break;
        await sleep(retryDelay);
      }

      console.log(`[pipeline] ${platform.name} 粘贴结果:`, resp);
      if (!resp?.ok) {
        const errMsg = resp?.error || "粘贴失败";
        await injectPageError(tab.id, platform.name, errMsg);
        results.push({ platform: platform.id, ok: false, error: errMsg, detail: resp });
        return results; // 粘贴失败立即中止，停在出错的平台 tab 上
      }
      results.push({ platform: platform.id, ok: true, detail: resp });

      // 粘贴完把该 tab 激活一下再切走，保证编辑器渲染（部分编辑器需要可见才渲染）
      await chrome.tabs.update(tab.id, { active: true });
      await sleep(BETWEEN_TABS_DELAY);
    } catch (err) {
      const errMsg = err?.message || String(err);
      console.log(`[pipeline] ${platform.name} 粘贴失败:`, errMsg);
      await injectPageError(tab.id, platform.name, errMsg);
      results.push({ platform: platform.id, ok: false, error: errMsg });
      return results; // 粘贴异常立即中止，停在出错的平台 tab 上
    }
  }

  // 所有已启用平台均粘贴成功时，在最后激活的页面注入成功提示
  if (lastActivatedTabId != null && results.length === enabled.length && results.every((r) => r.ok)) {
    const names = enabled.map((p) => p.name).join("、");
    await injectPageSuccess(lastActivatedTabId, names, "所有平台均已完成标题与正文粘贴。");
  }

  console.log("[pipeline] 全部完成:", results);
  return results;
}

// 在最后激活的平台页面注入全部成功提示条
async function injectPageSuccess(tabId, platformsText, message) {
  if (tabId == null) return;
  try {
    await activateTab(tabId).catch(() => {});
    const resp = await chrome.tabs
      .sendMessage(tabId, { type: "PIPELINE_SUCCESS", platforms: platformsText, message })
      .catch(() => null);
    if (resp?.ok) return;

    await chrome.scripting.executeScript({
      target: { tabId },
      func: (names, msg) => {
        const existing = document.getElementById("dianji-pipeline-banner");
        if (existing) existing.remove();
        const banner = document.createElement("div");
        banner.id = "dianji-pipeline-banner";
        Object.assign(banner.style, {
          position: "fixed",
          top: "16px",
          right: "16px",
          zIndex: "2147483647",
          maxWidth: "420px",
          padding: "12px 16px",
          borderRadius: "10px",
          background: "#dcfce7",
          border: "1px solid #22c55e",
          color: "#166534",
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
        titleSpan.textContent = `✅ ${names || "全部平台"} 粘贴成功`;
        const closeBtn = document.createElement("span");
        closeBtn.textContent = "✕";
        Object.assign(closeBtn.style, { cursor: "pointer", marginLeft: "12px", fontWeight: "700" });
        closeBtn.onclick = () => banner.remove();
        header.appendChild(titleSpan);
        header.appendChild(closeBtn);
        const body = document.createElement("div");
        body.style.wordBreak = "break-all";
        body.textContent = msg || "所有已启用平台均已完成标题与正文粘贴。";
        banner.appendChild(header);
        banner.appendChild(body);
        (document.body || document.documentElement).appendChild(banner);
      },
      args: [platformsText, message]
    });
  } catch (err) {
    console.warn("[pipeline] 注入页面成功提示失败:", err);
  }
}

// 在出错的平台页面注入错误提示条，方便直接看到失败原因
async function injectPageError(tabId, platformName, errorMsg) {
  if (tabId == null) return;
  try {
    await activateTab(tabId).catch(() => {});
    const resp = await chrome.tabs
      .sendMessage(tabId, { type: "PIPELINE_ERROR", platform: platformName, error: errorMsg })
      .catch(() => null);
    if (resp?.ok) return;

    // 兜底：若页面尚未触发 document_idle（例如加载超时），直接通过 scripting API 注入
    await chrome.scripting.executeScript({
      target: { tabId },
      func: (name, msg) => {
        const existing = document.getElementById("dianji-pipeline-error");
        if (existing) existing.remove();
        const banner = document.createElement("div");
        banner.id = "dianji-pipeline-error";
        Object.assign(banner.style, {
          position: "fixed",
          top: "16px",
          right: "16px",
          zIndex: "2147483647",
          maxWidth: "420px",
          padding: "12px 16px",
          borderRadius: "10px",
          background: "#fee2e2",
          border: "1px solid #ef4444",
          color: "#991b1b",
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
        titleSpan.textContent = `❌ ${name || "发布流水线"} 加载/发布失败`;
        const closeBtn = document.createElement("span");
        closeBtn.textContent = "✕";
        Object.assign(closeBtn.style, { cursor: "pointer", marginLeft: "12px", fontWeight: "700" });
        closeBtn.onclick = () => banner.remove();
        header.appendChild(titleSpan);
        header.appendChild(closeBtn);
        const body = document.createElement("div");
        body.style.wordBreak = "break-all";
        body.textContent = msg || "未知错误";
        banner.appendChild(header);
        banner.appendChild(body);
        (document.body || document.documentElement).appendChild(banner);
      },
      args: [platformName, errorMsg]
    });
  } catch (err) {
    console.warn("[pipeline] 注入页面错误提示失败:", err);
  }
}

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
      // 明确是未登录/登录态过期跳转，无需无效重试，直接暴露给用户处理
      if (errMsg.includes("未进入正确的发文页面") || errMsg.includes("登录态已过期")) {
        throw err;
      }
      if (attempt < maxRetries && platform.id === "wechat" && lastTabId != null) {
        await chrome.tabs.remove(lastTabId).catch(() => {});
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
  const pattern = (platform.matchUrl || platform.url)
    .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*");
  return new RegExp(`^${pattern}$`).test(url);
}

async function openPlatformTab(platform, onTabRef) {
  // 复用已打开的平台 tab（避免重复开新窗口），并用 navigateAndWait 避免竞态
  const existing = await chrome.tabs.query({ url: platform.matchUrl });
  if (existing.length > 0) {
    const t = existing[0];
    onTabRef?.(t.id);
    await activateTab(t.id);
    await navigateAndWait(t.id, { active: true, url: platform.url }, platform);
    return t;
  }
  const active = platform.id === "wechat";
  const tab = await chrome.tabs.create({ url: platform.url, active });
  onTabRef?.(tab.id);
  await waitForTabComplete(tab.id, platform);
  return tab;
}

// 操作前必须切换到对应 tab：激活 tab 并聚焦所在窗口
// （编辑器可见才渲染、剪贴板读写需要页面聚焦，后台 tab 上操作不可靠）
async function activateTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  await chrome.tabs.update(tabId, { active: true });
  if (tab.windowId != null) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  }
}

// 公众号重定向慢（root->home 实测可达 15s+），单独放宽超时
const WECHAT_LOAD_TIMEOUT = 60000;

function wechatEditorUrl(token) {
  // 实测验证过的「新建图文」URL（带 createType=0，缺了会被弹回首页）
  return (
    "https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit_v2" +
    `&action=edit&isNew=1&type=77&createType=0&token=${token}&lang=zh_CN`
  );
}

// 公众号专用：
// 1) 已有带 token 的公众号 tab -> 提取 token 后在新 tab 打开编辑页（若原 tab 是公众号首页则关闭）
// 2) 没有 -> 先开公众号首页拿 token，再在新 tab 打开编辑页并关闭首页
async function openWechatEditorTab(platform, onTabRef) {
  const mpTabs = await chrome.tabs.query({ url: platform.matchUrl });
  let cachedToken = null;
  let homeTabToClose = null;
  for (const t of mpTabs) {
    const m = (t.url || "").match(/[?&]token=([^&#]+)/);
    if (m) {
      cachedToken = m[1];
      if (!(t.url || "").includes("appmsg")) {
        homeTabToClose = t;
      }
      break;
    }
  }

  if (cachedToken) {
    console.log("[pipeline] 提取到公众号 token，在新 tab 打开编辑页:", cachedToken);
    const editorTab = await openWechatEditorInNewTab(cachedToken, platform, onTabRef);
    if (homeTabToClose) {
      await chrome.tabs.remove(homeTabToClose.id).catch(() => {});
    }
    return editorTab;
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

// 只要首页 URL 出现 token= 就立即返回，不死等首页全部子资源触发 status === "complete"
function waitForTabToken(tabId, platform, timeout = WECHAT_LOAD_TIMEOUT) {
  return new Promise((resolve, reject) => {
    let lastUrl = "";
    let lastStatus = "";
    const pollTimer = setInterval(check, 1000);
    const timeoutTimer = setTimeout(() => {
      cleanup();
      reject(new Error(`${platform.name} 首页等待 token 超时 (url=${lastUrl}, status=${lastStatus})`));
    }, timeout);

    function cleanup() {
      clearInterval(pollTimer);
      clearTimeout(timeoutTimer);
      chrome.tabs.onUpdated.removeListener(listener);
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
      } catch {
        // tab 已关闭等情况：等超时兜底
      }
    }

    function listener(updatedTabId) {
      if (updatedTabId !== tabId) return;
      check();
    }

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
  // 旧 token 已过期，微信后台把页面弹回了登录页/错误页
  throw new Error(`公众号登录态已过期，请先在打开的页面扫码登录 (当前URL: ${landed.url || ""})`);
}

// 等待公众号编辑页落地：
// - status === "complete" 且 URL 含 appmsg + token= -> 立即放行
// - 若 URL 已经在 appmsg + token= 但某个子资源一直卡住 onload（status 持续 loading），12s 后也放行给粘贴重试阶段探测 DOM
// - 若 status === "complete" 但落地到登录页/其他页 -> 2s 确认后放行，由上层报登录过期
function waitForWechatEditorReady(tabId, platform) {
  return new Promise((resolve, reject) => {
    let settleTimer = null;
    let loadingGraceTimer = null;
    let lastUrl = "";
    let lastStatus = "";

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

        // 已完成加载但既不是 appmsg 也不含 token（例如被弹回登录页），给 2s 观察是否还有 JS 二次跳转
        if (!settleTimer) {
          settleTimer = setTimeout(() => {
            cleanup();
            resolve();
          }, 2000);
        }
      } catch {
        // tab 已关闭等情况：等超时兜底
      }
    }

    function listener(updatedTabId) {
      if (updatedTabId !== tabId) return;
      check();
    }
    chrome.tabs.onUpdated.addListener(listener);
    check();
  });
}

// WeMD 预处理：打开/复用 wemd tab，填 markdown、点「复制到公众号」、读回富文本 HTML
async function preprocessWechatHtml(markdown) {
  const tab = await openWemdTab();
  await sleep(TAB_SETTLE_DELAY);

  // 「复制到公众号」写系统剪贴板 + 读回 HTML 都需要页面处于聚焦状态
  // 操作前必须切到 wemd tab 并聚焦窗口
  await activateTab(tab.id);
  await sleep(ACTION_STEP_DELAY);

  const resp = await chrome.tabs.sendMessage(tab.id, { type: "WEMD_FILL", markdown });
  if (!resp?.ok) return resp || { ok: false, error: "wemd 无响应" };
  await sleep(ACTION_STEP_DELAY);
  await chrome.tabs.remove(tab.id).catch(() => {});
  return { ok: true, html: resp.html };
}

async function openWemdTab() {
  const existing = await chrome.tabs.query({ url: WEMD.matchUrl });
  if (existing.length > 0) {
    const t = existing[0];
    await reloadAndWait(t.id, { name: "WeMD" }); // 先挂监听再 reload，避免竞态
    return t;
  }
  const tab = await chrome.tabs.create({ url: WEMD.url, active: false });
  await waitForTabComplete(tab.id, { name: "WeMD" });
  return tab;
}

// 先注册 onUpdated 监听再执行导航，确保不会在页面开始 loading 前误判旧的 complete 状态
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
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error(`${platform.name} 页面加载超时`));
    }, timeout);

    async function maybeResolve() {
      if (!sawLoading) return;
      try {
        const t = await chrome.tabs.get(tabId);
        if (t.status === "complete" && (!urlIncludes || (t.url || "").includes(urlIncludes))) {
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      } catch {
        // tab 已关闭等情况：等超时兜底
      }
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

    chrome.tabs.onUpdated.addListener(listener);
    Promise.resolve()
      .then(actionFn)
      .then(() => maybeResolve())
      .catch((err) => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        reject(err);
      });
  });
}

// waitForTabComplete：等 tab 加载完成；urlIncludes 传入时还要求 URL 包含该串
// （用于公众号这类会连续重定向的站点，等最终落地的 URL）；timeout 可覆盖默认 20s
function waitForTabComplete(tabId, platform, urlIncludes, timeout = TAB_LOAD_TIMEOUT) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error(`${platform.name} 页面加载超时`));
    }, timeout);

    async function satisfied() {
      const t = await chrome.tabs.get(tabId);
      return t.status === "complete" && (!urlIncludes || (t.url || "").includes(urlIncludes));
    }

    async function maybeResolve() {
      try {
        if (await satisfied()) {
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      } catch {
        // tab 已关闭等情况：等超时兜底
      }
    }

    function listener(updatedTabId) {
      if (updatedTabId !== tabId) return;
      maybeResolve();
    }
    chrome.tabs.onUpdated.addListener(listener);

    // tab 可能已经满足条件
    maybeResolve();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
