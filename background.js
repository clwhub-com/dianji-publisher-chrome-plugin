// 后台 service worker：流水线调度中枢
// 职责：收到 PIPELINE_START -> 依次打开平台页 -> 等 tab 加载 -> 发粘贴指令

// 注意：MV3 service worker 引入共享配置可用 importScripts("config/platforms.js")，
//      骨架阶段先内置一份精简配置，后续与 config/platforms.js 合并统一。

const PLATFORMS = [
  { id: "juejin", name: "掘金", url: "https://juejin.cn/editor/drafts/new", matchUrl: "https://juejin.cn/editor/drafts/*", enabled: false },
  { id: "zhihu", name: "知乎专栏", url: "https://zhuanlan.zhihu.com/write", matchUrl: "https://zhuanlan.zhihu.com/write*", enabled: false },
  { id: "cnblogs", name: "博客园", url: "https://i.cnblogs.com/posts/edit", matchUrl: "https://i.cnblogs.com/posts/edit*", enabled: false },
  // 微信公众号：编辑页 URL 需要动态 token，先开首页由 content script 取 token 再跳转，
  // 流程为两段式（deferred），见 runPipeline 中的二次等待逻辑
  { id: "wechat", name: "微信公众号", url: "https://mp.weixin.qq.com/", matchUrl: "https://mp.weixin.qq.com/*", enabled: true }
];

// WeMD 排版器（公众号前置步骤）：填入 markdown -> 点「复制到公众号」-> 剪贴板得到带样式 HTML
const WEMD = { url: "https://edit.wemd.app/", matchUrl: "https://edit.wemd.app/*" };

const TAB_LOAD_TIMEOUT = 20000;
const TAB_SETTLE_DELAY = 1500;
const BETWEEN_TABS_DELAY = 500;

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

async function runPipelineInner({ markdown, title, sourceUrl }) {
  const enabled = PLATFORMS.filter((p) => p.enabled);
  console.log("[pipeline] 启动，平台:", enabled.map((p) => p.id).join(", "));

  // 预处理：公众号需要带样式富文本，先经 WeMD 排版复制（在打开各平台 tab 之前）
  let wechatHtml = null;
  if (enabled.some((p) => p.id === "wechat")) {
    try {
      const r = await preprocessWechatHtml(markdown);
      if (r.ok && r.html) {
        wechatHtml = r.html;
        console.log("[pipeline] WeMD 排版成功，HTML 长度:", r.html.length);
      } else {
        console.warn("[pipeline] WeMD 排版失败，公众号将退回纯文本粘贴:", r?.error);
      }
    } catch (err) {
      console.warn("[pipeline] WeMD 预处理异常:", err);
    }
  }

  const results = [];

  for (const platform of enabled) {
    try {
      let tab;
      if (platform.id === "wechat") {
        // 公众号：优先复用带 token 的 tab 提取 token 后新开编辑页；没有才走 root 等重定向
        tab = await openWechatEditorTab(platform);
        await sleep(1500); // 编辑器（新编辑器/UEditor）初始渲染缓冲
      } else {
        tab = await openPlatformTab(platform);
        await waitForTabComplete(tab.id, platform);
        await sleep(TAB_SETTLE_DELAY);
      }

      // 粘贴前必须切到该 tab（编辑器渲染/焦点依赖前台）
      await activateTab(tab.id);

      // 粘贴：编辑器未就绪时 content script 返回 retry，公众号最多重试 8 次
      const maxAttempts = platform.id === "wechat" ? 8 : 5;
      const retryDelay = platform.id === "wechat" ? 1500 : 2000;
      let resp = null;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        resp = await chrome.tabs.sendMessage(tab.id, {
          type: "PIPELINE_PASTE",
          markdown,
          title,
          html: platform.id === "wechat" ? wechatHtml : undefined
        }).catch((err) => ({ ok: false, retry: true, error: String(err) }));
        if (!resp?.retry) break;
        await sleep(retryDelay);
      }
      console.log(`[pipeline] ${platform.name} 粘贴结果:`, resp);
      results.push({ platform: platform.id, ok: !!resp?.ok, detail: resp });

      // 粘贴完把该 tab 激活一下再切走，保证编辑器渲染（部分编辑器需要可见才渲染）
      await chrome.tabs.update(tab.id, { active: true });
      await sleep(BETWEEN_TABS_DELAY);
    } catch (err) {
      console.error(`[pipeline] ${platform.name} 失败:`, err);
      results.push({ platform: platform.id, ok: false, error: String(err) });
    }
  }

  // 最后回到来源页
  console.log("[pipeline] 全部完成:", results);
  return results;
}

async function openPlatformTab(platform) {
  // 复用已打开的平台 tab（避免重复开新窗口）
  const existing = await chrome.tabs.query({ url: platform.matchUrl });
  if (existing.length > 0) {
    const t = existing[0];
    await chrome.tabs.update(t.id, { active: true, url: platform.url }); // 重新指向新建文章页
    return t;
  }
  const active = platform.id === "wechat";
  return chrome.tabs.create({ url: platform.url, active });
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
async function openWechatEditorTab(platform) {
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
    const editorTab = await openWechatEditorInNewTab(cachedToken, platform);
    if (homeTabToClose) {
      await chrome.tabs.remove(homeTabToClose.id).catch(() => {});
    }
    return editorTab;
  }

  console.log("[pipeline] 无带 token 的公众号 tab，先开首页拿 token");
  const homeTab = await chrome.tabs.create({ url: "https://mp.weixin.qq.com/", active: true });
  await activateTab(homeTab.id);
  const token = await waitForTabToken(homeTab.id, platform, WECHAT_LOAD_TIMEOUT);

  const editorTab = await openWechatEditorInNewTab(token, platform);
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

async function openWechatEditorInNewTab(token, platform) {
  const tab = await chrome.tabs.create({ url: wechatEditorUrl(token), active: true });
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
  await sleep(500);

  const resp = await chrome.tabs.sendMessage(tab.id, { type: "WEMD_FILL", markdown });
  if (!resp?.ok) return resp || { ok: false, error: "wemd 无响应" };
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
