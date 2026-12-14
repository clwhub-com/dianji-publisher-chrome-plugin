// 平台页内容脚本：接收 background 指令，把 Markdown / 内联样式 HTML 粘贴进各平台编辑器
// 生效范围：见 manifest.json content_scripts 第二条 matches

(() => {
  if (window.__pomo_platform_injected__) return;
  window.__pomo_platform_injected__ = true;

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === "PIPELINE_ERROR") {
      showPipelineBanner("error", msg.platform, msg.error);
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "PIPELINE_SUCCESS") {
      showPipelineBanner("success", msg.platforms, msg.message);
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "CHECK_SITE_PERMISSIONS") {
      checkSitePermissions(msg)
        .then((r) => sendResponse(r))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
    if (msg.type === "WEMD_CHECK_CLIPBOARD") {
      checkSitePermissions({ siteName: "WeMD", permissions: ["clipboard-read", "clipboard-write"] })
        .then((r) => sendResponse(r))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
    if (msg.type === "WEMD_FILL") {
      doFillWemd(msg)
        .then((r) => sendResponse(r))
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
    if (msg.type !== "PIPELINE_PASTE") return false;
    doPaste(msg)
      .then((r) => sendResponse(r))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  });

  // ==================== 页面状态提示条 ====================

  function showPipelineBanner(kind, titleText, detailText) {
    const isSuccess = kind === "success";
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
    titleSpan.textContent = isSuccess
      ? `✅ ${titleText || "全部平台"} 粘贴成功`
      : `❌ ${titleText || "发布流水线"} 加载/发布失败`;
    const closeBtn = document.createElement("span");
    closeBtn.textContent = "✕";
    Object.assign(closeBtn.style, { cursor: "pointer", marginLeft: "12px", fontWeight: "700" });
    closeBtn.addEventListener("click", () => banner.remove());
    header.appendChild(titleSpan);
    header.appendChild(closeBtn);

    const body = document.createElement("div");
    body.style.wordBreak = "break-all";
    body.textContent = detailText || (isSuccess ? "所有已启用平台均已完成标题与正文粘贴。" : "未知错误");

    banner.appendChild(header);
    banner.appendChild(body);
    (document.body || document.documentElement).appendChild(banner);
  }

  // ==================== 网站权限通用校验 ====================

  const PERMISSION_LABELS = {
    "clipboard-read": "剪贴板读取",
    "clipboard-write": "剪贴板写入"
  };

  async function checkSitePermissions({ siteName = location.hostname, permissions = [] } = {}) {
    if (permissions.length === 0) {
      return { ok: true };
    }

    const needsClipboard = permissions.some((p) => p.startsWith("clipboard-"));
    if (needsClipboard && !navigator.clipboard) {
      return { ok: false, error: `${siteName} 当前页面不支持剪贴板 API（navigator.clipboard 不可用）` };
    }

    if (navigator.permissions?.query) {
      for (const name of permissions) {
        try {
          const status = await navigator.permissions.query({ name });
          if (status.state !== "granted") {
            const isDenied = status.state === "denied";
            const label = PERMISSION_LABELS[name] || name;
            return {
              ok: false,
              permissionDenied: true,
              shouldPrompt: !isDenied,
              missingPermission: name,
              error: isDenied
                ? `${siteName} (${location.origin}) 的${label}权限（${name}）已被禁止。请点击浏览器地址栏左侧图标将「剪贴板」设为「允许」后重试`
                : `${siteName} (${location.origin}) 尚未授予${label}权限（${name}）。请在弹出的授权窗口中点击「允许」通过授权；若未弹出，请点击地址栏左侧图标将「剪贴板」设为「允许」后重试`
            };
          }
        } catch {
          // 部分环境可能不支持某项 permissions.query 名称，继续后续校验
        }
      }
    }

    if (permissions.includes("clipboard-read")) {
      try {
        await navigator.clipboard.read();
      } catch (err) {
        return {
          ok: false,
          permissionDenied: true,
          shouldPrompt: true,
          missingPermission: "clipboard-read",
          error: `${siteName} 剪贴板读取权限未授权或被阻止（${err?.message || String(err)}）。请在弹出的授权窗口中点击「允许」通过授权，或检查地址栏左侧权限设置`
        };
      }
    }

    return { ok: true };
  }

  // ==================== WeMD 排版预处理 ====================

  async function doFillWemd({ markdown }) {
    const editor = findWemdEditor();
    if (!editor) {
      return { ok: false, error: "未找到 wemd 编辑器" };
    }

    editor.focus();
    await clearAndWait(document, editor);
    execCmd(document, "insertText", markdown);

    await sleep(500);

    const btn = document.querySelector('button[aria-label="复制到公众号"]');
    if (!btn) {
      return { ok: false, error: '未找到 button[aria-label="复制到公众号"] 按钮' };
    }
    btn.click();

    return { ok: true, clicked: true };
  }

  function findWemdEditor() {
    const candidates = document.querySelectorAll(
      ".cm-content, .cm-editor [contenteditable=true], textarea, [contenteditable=true]"
    );
    return [...candidates].find((el) => isVisibleElement(el, 200, 100)) || null;
  }

  // ==================== 粘贴分发入口 ====================

  async function doPaste({ markdown, title, html, titleMaxLength }) {
    const resolvedTitle = titleMaxLength && title ? title.slice(0, titleMaxLength) : title;

    switch (location.hostname) {
      case "mp.weixin.qq.com":
        return doPasteWechat({ markdown, title: resolvedTitle, html });
      case "i.cnblogs.com":
        return doPasteCnblogs({ markdown, title: resolvedTitle });
      case "editor.csdn.net":
        return doPasteCsdn({ markdown, title: resolvedTitle });
      case "zhuanlan.zhihu.com":
        return doPasteZhihu({ markdown, title: resolvedTitle, html });
      case "juejin.cn":
        return doPasteJuejin({ markdown, title: resolvedTitle });
      case "mp.sohu.com":
        return doPasteSohu({ markdown, title: resolvedTitle, html });
      case "baijiahao.baidu.com":
        return doPasteBaijiahao({ markdown, title: resolvedTitle, html });
      case "mp.toutiao.com":
        return doPasteToutiao({ markdown, title: resolvedTitle, html });
      case "creator.douyin.com":
        return doPasteDouyin({ markdown, title: resolvedTitle, html });
      case "developer.cloud.tencent.com":
        return doPasteTencentCloud({ markdown, title: resolvedTitle });
      case "developer.aliyun.com":
        return doPasteAliyun({ markdown, title: resolvedTitle });
      default:
        return doPasteGeneric({ markdown, title: resolvedTitle });
    }
  }

  async function doPasteGeneric({ markdown, title }) {
    const editor = findGenericEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "未找到编辑器元素" };
    }

    await fillTitle(title);
    editor.focus();

    if (editor.tagName !== "TEXTAREA" && editor.tagName !== "INPUT") {
      const dt = new DataTransfer();
      dt.setData("text/plain", markdown);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      if (getEditorText(editor).trim().length > 0) {
        return { ok: true, method: "paste-event" };
      }
    }

    await clearAndWait(document, editor);
    const ok = execCmd(document, "insertText", markdown);
    return ok ? { ok: true, method: "insertText" } : { ok: false, error: "粘贴失败" };
  }

  // ==================== 各平台适配器 ====================

  async function doPasteCnblogs({ markdown, title }) {
    const editor = findCnblogsEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "博客园编辑器尚未就绪" };
    }

    await fillTitle(title);
    return pastePlainMarkdown(editor, markdown, "cnblogs", "博客园");
  }

  function findCnblogsEditor() {
    return findBestEditor(
      "#md-editor, textarea[placeholder*='Markdown' i], textarea[formcontrolname='postBody'], .CodeMirror, .cm-content, [contenteditable=true], textarea",
      { minWidth: 150, minHeight: 80, allowIframe: true, iframeMinHeight: 80, exclude: (el) => el.id === "post-title" }
    );
  }

  async function doPasteCsdn({ markdown, title }) {
    const editor = findCsdnEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "CSDN 编辑器尚未就绪" };
    }

    await fillTitle(title);
    return pastePlainMarkdown(editor, markdown, "csdn", "CSDN");
  }

  function findCsdnEditor() {
    return findBestEditor(
      'pre[contenteditable="true"], .editor [contenteditable="true"], [contenteditable="true"], textarea',
      { minWidth: 150, minHeight: 80, allowIframe: true, iframeMinHeight: 80, exclude: (el) => el.id === "article-title" }
    );
  }

  async function doPasteTencentCloud({ markdown, title }) {
    let editor = findTencentCloudMdEditor();
    if (!editor) {
      const switchBtn = findTencentCloudSwitchMdButton();
      if (!switchBtn) {
        return { ok: false, retry: true, error: "腾讯云编辑器尚未就绪" };
      }
      switchBtn.click();
      // 点击「切换 MD 编辑器」无确认弹窗，等待 CM6 Markdown 编辑器渲染完成
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        await sleep(200);
        editor = findTencentCloudMdEditor();
        if (editor) break;
      }
      if (!editor) {
        return { ok: false, retry: true, error: "腾讯云切换 MD 编辑器超时" };
      }
    }

    if (title) {
      const titleEl = document.querySelector("textarea.cdc-article-editor__title-input");
      if (titleEl) {
        await fillTitleElement(titleEl, title);
      } else {
        await fillTitle(title);
      }
    }

    editor.focus();
    await clearAndWait(document, editor);
    execCmd(document, "insertText", markdown);
    await sleep(250);

    return (editor.innerText || editor.textContent || "").trim()
      ? { ok: true, method: "tencent-cm6-insertText" }
      : { ok: false, error: "腾讯云正文写入失败：内容未写入编辑器" };
  }

  function findTencentCloudMdEditor() {
    const candidates = document.querySelectorAll(
      '.cm-editor .cm-content[contenteditable="true"][data-language="markdown"], .cm-editor .cm-content[contenteditable="true"]'
    );
    return [...candidates].find((el) => isVisibleElement(el, 150, 50)) || null;
  }

  function findTencentCloudSwitchMdButton() {
    const btns = document.querySelectorAll(".cdc-article-editor__header-opts .header-btn");
    return (
      [...btns].find((el) => {
        const text = (el.textContent || "").replace(/\s+/g, "");
        return text.includes("切换") && text.toUpperCase().includes("MD");
      }) || null
    );
  }

  async function doPasteAliyun({ markdown, title }) {
    const editor = findAliyunEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "阿里云编辑器尚未就绪" };
    }

    if (title) {
      const titleEl = document.querySelector('input#title[placeholder*="标题"], input#title');
      if (titleEl) {
        await fillTitleElement(titleEl, title);
      } else {
        await fillTitle(title);
      }
    }

    return pastePlainMarkdown(editor, markdown, "aliyun", "阿里云");
  }

  function findAliyunEditor() {
    const candidates = document.querySelectorAll(".mditor .body .editor textarea.textarea");
    return [...candidates].find((el) => isVisibleElement(el, 150, 80)) || null;
  }

  async function doPasteJuejin({ markdown, title }) {
    const editor = findJuejinEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "掘金编辑器尚未就绪" };
    }

    await fillTitle(title);

    // CM5 用内部 textarea，CM6(bytemd) 用 .cm-content 作为实际输入载体
    const target = findJuejinTarget(editor);
    target.focus();
    await clearAndWait(document, target);
    execCmd(document, "insertText", markdown);
    await sleep(250);

    return readJuejinText(editor)
      ? { ok: true, method: "juejin-insertText" }
      : { ok: false, error: "掘金正文写入失败：内容未写入编辑器" };
  }

  function findJuejinEditor() {
    return findBestEditor(
      ".bytemd-editor .cm-editor, .bytemd-editor .cm-content, .cm-editor, .cm-content, .CodeMirror, textarea",
      { minWidth: 150, minHeight: 50 }
    );
  }

  function findJuejinTarget(editor) {
    if (editor.classList.contains("CodeMirror")) {
      return editor.querySelector("textarea, .CodeMirror-code[contenteditable=true]") || editor;
    }
    if (editor.classList.contains("cm-editor")) {
      return editor.querySelector(".cm-content[contenteditable=true]") || editor;
    }
    return editor;
  }

  function readJuejinText(editor) {
    const content = editor.querySelector(".cm-content, .CodeMirror-code");
    const node = content || editor;
    return (node.innerText || node.textContent || node.value || "").trim();
  }

  async function doPasteZhihu({ markdown, title, html }) {
    const editor = findZhihuEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "知乎编辑器尚未就绪" };
    }

    await fillTitle(title);
    return pasteRichHtml(editor, { html, markdown, label: "zhihu", platformName: "知乎" });
  }

  function findZhihuEditor() {
    return findBestEditor(
      '.public-DraftEditor-content, .ProseMirror, .DraftEditor-editorContainer [contenteditable], div[role="textbox"], [contenteditable="true"], [contenteditable=""]',
      { minWidth: 150, minHeight: 16 }
    );
  }

  async function doPasteSohu({ markdown, title, html }) {
    const editor = findSohuEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "搜狐号编辑器尚未就绪" };
    }

    await fillTitle(title);
    return pasteRichHtml(editor, { html, markdown, label: "sohu", platformName: "搜狐号" });
  }

  function findSohuEditor() {
    return findBestEditor(
      '.ProseMirror, .ql-editor, .w-e-text, .public-DraftEditor-content, [contenteditable="true"], [contenteditable=""]',
      { minWidth: 150, minHeight: 16, allowIframe: true, iframeMinHeight: 40 }
    );
  }

  async function doPasteToutiao({ markdown, title, html }) {
    const editor = findToutiaoEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "头条编辑器尚未就绪" };
    }

    await fillTitle(title);
    const result = await pasteRichHtml(editor, { html, markdown, label: "toutiao", platformName: "头条" });
    // 头条 Syllepsis(ProseMirror) 粘贴大段内容后会把插入片段置为选中态（蓝底全选），
    // 这里主动收起选区、让光标落在末尾，避免后续误输入替换整篇
    collapseSelectionToEnd(editor);
    return result;
  }

  function findToutiaoEditor() {
    return (
      findBestEditor(".ProseMirror", { minWidth: 150, minHeight: 16 }) ||
      findBestEditor(
        'div[contenteditable="true"][data-placeholder], .editor-content[contenteditable="true"], [contenteditable="true"], [contenteditable=""]',
        { minWidth: 150, minHeight: 16, allowIframe: true, iframeMinHeight: 40 }
      )
    );
  }

  async function doPasteDouyin({ markdown, title, html }) {
    const editor = findDouyinEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "抖音编辑器尚未就绪" };
    }

    await fillTitle(title);
    const result = await pasteRichHtml(editor, { html, markdown, label: "douyin", platformName: "抖音" });
    // 抖音正文同为字节系富文本编辑器，粘贴后可能自带选中态，统一收起为末尾光标
    collapseSelectionToEnd(editor);
    return result;
  }

  function findDouyinEditor() {
    return findBestEditor(
      '.ProseMirror, .editor-kit-outer-container [contenteditable="true"], .outerdocbody [contenteditable="true"], div[role="textbox"], div[contenteditable="true"], [contenteditable="true"], [contenteditable=""]',
      { minWidth: 150, minHeight: 16, allowIframe: true, iframeMinHeight: 40 }
    );
  }

  async function doPasteBaijiahao({ markdown, title, html }) {
    const editor = findBaijiahaoEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "百家号编辑器尚未就绪" };
    }

    if (title) {
      const titleEl = findBaijiahaoTitleElement(editor);
      if (titleEl) {
        if (titleEl.tagName === "TEXTAREA" || titleEl.tagName === "INPUT") {
          await fillTitleElement(titleEl, title);
        } else {
          await fillLexicalTitle(titleEl, title);
        }
      } else {
        console.warn("[pomo] 未找到百家号标题输入框");
      }
    }

    return pasteRichHtml(editor, { html, markdown, label: "baijiahao", platformName: "百家号" });
  }

  function findBaijiahaoEditor() {
    return findBestEditor(
      '.ProseMirror, .ql-editor, [contenteditable="true"], [contenteditable=""]',
      {
        minWidth: 150,
        minHeight: 16,
        allowIframe: true,
        iframeFirst: true,
        iframeMinHeight: 40,
        exclude: (el) => Boolean(el.closest('[data-testid="news-title-input"]'))
      }
    );
  }

  function findBaijiahaoTitleElement(bodyEditor) {
    // 1) 百家号新版 Lexical 标题框（优先匹配，避开内部隐藏的 simulator textarea）
    const lexicalTitle = document.querySelector(
      '[data-testid="news-title-input"] [contenteditable="true"], [data-testid="news-title-input"] [data-lexical-editor="true"]'
    );
    if (lexicalTitle) return lexicalTitle;

    const basic = findVisibleTitleElement();
    if (basic) return basic;

    // 2) 含 title 类名/ID 的可见输入元素
    const classSelectors = [
      '[class*="title" i] [contenteditable="true"]',
      '[class*="title" i] textarea',
      '[class*="title" i] input',
      'textarea[class*="title" i]',
      'input[class*="title" i]',
      '[id*="title" i] textarea',
      '[id*="title" i] input'
    ];
    const byClass = [...document.querySelectorAll(classSelectors.join(", "))].find((el) => {
      if (/simulator/i.test(el.className || "")) return false;
      return isVisibleElement(el, 120, 16);
    });
    if (byClass) return byClass;

    // 3) 位置兜底：正文编辑器上方可见的第一个宽输入框
    const bodyRect = bodyEditor?.ownerDocument === document
      ? bodyEditor.getBoundingClientRect()
      : [...document.querySelectorAll("iframe")].find((f) => {
          try { return f.contentDocument?.body === bodyEditor; } catch { return false; }
        })?.getBoundingClientRect();

    const inputs = [...document.querySelectorAll('textarea, input[type="text"], input:not([type])')].filter((el) => {
      if (/simulator/i.test(el.className || "")) return false;
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (r.width <= 200 || r.height < 18 || r.height > 150) return false;
      if (s.display === "none" || s.visibility === "hidden") return false;
      return !bodyRect || r.top < bodyRect.top;
    });
    return inputs.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0] || null;
  }

  function isWechatEditPage() {
    return /cgi-bin\/appmsg/.test(location.pathname + location.search) && /token=\d+/.test(location.search);
  }

  async function doPasteWechat({ markdown, title, html }) {
    if (!isWechatEditPage()) {
      return { ok: false, retry: true, error: "尚未进入公众号编辑页" };
    }

    let titleFilled = !title;
    if (title) {
      const titleEl = findVisibleTitleElement();
      if (!titleEl) {
        return { ok: false, retry: true, error: "公众号标题输入框尚未就绪" };
      }
      await fillTitleElement(titleEl, title);
      titleFilled = getEditorText(titleEl).trim().length > 0;
    }

    const body = findWechatBody();
    if (!body || !body.isContentEditable) {
      return { ok: false, retry: true, error: "公众号编辑器正文未就绪" };
    }

    const doc = body.ownerDocument || document;
    body.focus();
    await clearAndWait(doc, body);

    if (!html) {
      return { ok: false, error: "公众号需要富文本 HTML，但未获取到排版结果" };
    }

    const dt = new DataTransfer();
    dt.setData("text/html", html);
    dt.setData("text/plain", markdown);
    body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    // 微信编辑器对合成 paste 的处理是异步的：等它完成后再校验结果，
    // 避免同步读到空而二次写入（去掉 innerHTML 兜底，杜绝正文重复两遍）
    await sleep(300);
    return body.textContent.trim()
      ? { ok: true, method: "wechat-html", titleFilled }
      : { ok: false, error: "公众号富文本 HTML 写入失败" };
  }

  function findWechatBody() {
    const iframeBody = findSameOriginIframeBody(100, 40);
    if (iframeBody) return iframeBody;

    // 公众号正文是页面中面积最大的可见 contenteditable（标题仅一行，面积远小于正文区）
    const nodes = [...document.querySelectorAll("[contenteditable=true]")].filter((el) =>
      isVisibleElement(el, 100, 40)
    );
    return sortByAreaDesc(nodes)[0] || null;
  }

  // ==================== 公共粘贴引擎 ====================

  async function pastePlainMarkdown(editor, markdown, label, platformName) {
    editor.focus();

    if (editor.tagName === "TEXTAREA") {
      await clearAndWait(document, editor);
      execCmd(document, "insertText", markdown);
      if (!editor.value.trim()) {
        setNativeValue(editor, markdown);
      }
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return editor.value.trim()
        ? { ok: true, method: `${label}-textarea` }
        : { ok: false, error: `${platformName} textarea 写入失败` };
    }

    if (editor.isContentEditable) {
      // markdown 源码编辑器（如 CSDN 的 pre[contenteditable]）：先清空停顿再直接写入纯文本。
      // pre 的 white-space:pre 会保留 \n 换行；execCommand insertText 会丢失换行导致格式错乱，故弃用。
      if (editor.textContent) {
        editor.textContent = "";
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        await sleep(300);
      }
      editor.textContent = markdown;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      return getEditorText(editor).trim()
        ? { ok: true, method: `${label}-contenteditable` }
        : { ok: false, error: `${platformName}正文写入失败` };
    }

    return { ok: false, error: `不支持的${platformName}编辑器类型: ${editor.tagName}` };
  }

  async function pasteRichHtml(editor, { html, label, platformName }) {
    if (!html) {
      return { ok: false, error: `${platformName}需要富文本 HTML，但未获取到排版结果` };
    }

    const doc = editor.ownerDocument || document;
    editor.focus();
    await sleep(100);
    if (getEditorText(editor).trim()) {
      await clearAndWait(doc, editor);
    }
    const beforeText = getEditorText(editor).trim();
    const isWritten = () => {
      const afterText = getEditorText(editor).trim();
      if (!afterText) return false;
      if (!beforeText) return true;
      return afterText !== beforeText && afterText.length > beforeText.length;
    };

    const tmp = document.createElement("div");
    tmp.innerHTML = html;
    const plainText = tmp.textContent || "";

    // 1) 优先走真实系统剪贴板 + 原生 paste（与手动 Cmd+V 行为一致）
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([plainText], { type: "text/plain" })
        })
      ]);
      editor.focus();
      await sleep(80);
      const nativeOk = execCmd(doc, "paste");
      await sleep(600);
      if (isWritten()) {
        console.log(`[pomo] ${platformName}通过原生剪贴板 paste 写入成功, nativeOk=`, nativeOk);
        return { ok: true, method: `${label}-native-paste` };
      }
    } catch (err) {
      console.warn(`[pomo] ${platformName}原生剪贴板 paste 失败，尝试合成事件:`, err);
    }

    // 2) 合成 ClipboardEvent("paste")
    const dt = new DataTransfer();
    dt.setData("text/html", html);
    dt.setData("text/plain", plainText);
    editor.focus();
    await sleep(80);
    editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(600);
    if (isWritten()) {
      console.log(`[pomo] ${platformName}通过 paste-event 写入成功`);
      return { ok: true, method: `${label}-paste-event` };
    }

    // 3) insertHTML
    execCmd(doc, "insertHTML", html);
    await sleep(300);
    if (isWritten()) {
      console.log(`[pomo] ${platformName}通过 execCommand insertHTML 写入成功`);
      return { ok: true, method: `${label}-execCommand-insertHTML` };
    }

    // 4) innerHTML
    editor.innerHTML = html;
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    await sleep(150);
    return isWritten()
      ? { ok: true, method: `${label}-innerHTML` }
      : { ok: false, error: `${platformName}富文本 HTML 写入失败` };
  }

  function collapseSelectionToEnd(editor) {
    // 头条 Syllepsis(ProseMirror) 粘贴后自带全选选中态，这里把它收起为末尾光标
    try {
      const doc = editor.ownerDocument || document;
      editor.focus();
      const sel = doc.getSelection();
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
        const range = sel.getRangeAt(0);
        const end = doc.createRange();
        end.setStart(range.endContainer, range.endOffset);
        end.collapse(true);
        sel.removeAllRanges();
        sel.addRange(end);
      }
      // 再派发一次右方向键，让 ProseMirror 内部 selection 同步为末尾光标
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowRight",
          code: "ArrowRight",
          keyCode: 39,
          bubbles: true,
          cancelable: true
        })
      );
    } catch (err) {
      console.warn("[pomo] 收起选区失败:", err);
    }
  }

  // ==================== 标题与通用 DOM 工具 ====================

  async function fillLexicalTitle(titleEl, short) {
    // Lexical 会在加载时恢复草稿旧标题，且 selection 从 DOM 异步同步。
    // 先全选并等待 selection 同步，再用 InputEvent 覆盖；若仍不一致则全选删除后重填。
    titleEl.focus();
    await sleep(50);
    execCmd(document, "selectAll");
    await sleep(120);

    titleEl.dispatchEvent(
      new InputEvent("input", {
        data: short,
        inputType: "insertText",
        bubbles: true,
        cancelable: true
      })
    );
    await sleep(120);

    if (getEditorText(titleEl).trim() !== short) {
      execCmd(document, "selectAll");
      await sleep(80);
      execCmd(document, "delete");
      await sleep(300);
      execCmd(document, "insertText", short);
      await sleep(80);
    }
  }

  function findBestEditor(
    selectors,
    { minWidth = 150, minHeight = 16, allowIframe = false, iframeFirst = false, iframeMinHeight = 40, exclude = null } = {}
  ) {
    if (allowIframe && iframeFirst) {
      const iframeBody = findSameOriginIframeBody(minWidth, iframeMinHeight);
      if (iframeBody) return iframeBody;
    }
    const candidates = [...document.querySelectorAll(selectors)].filter((el) => {
      if (isTitleElement(el)) return false;
      if (exclude && exclude(el)) return false;
      return isVisibleElement(el, minWidth, minHeight);
    });
    if (candidates.length > 0) {
      return sortByAreaDesc(candidates)[0];
    }
    return allowIframe && !iframeFirst ? findSameOriginIframeBody(minWidth, iframeMinHeight) : null;
  }

  function findVisibleTitleElement() {
    const selectors = [
      'textarea[placeholder*="标题"]',
      'input[placeholder*="标题"]',
      "#title",
      "#post-title",
      '[data-placeholder*="标题"]',
      '[placeholder*="标题"]',
      '[aria-label*="标题"]',
      'input[formcontrolname="title"]',
      'input[name*="Title" i]'
    ];
    const candidates = [...document.querySelectorAll(selectors.join(", "))];
    return candidates.find((el) => isVisibleElement(el, 50, 10)) || candidates[0] || null;
  }

  async function fillTitle(title) {
    if (!title) return;
    const titleInput = findVisibleTitleElement();
    if (titleInput) {
      await fillTitleElement(titleInput, title);
    }
  }

  async function fillTitleElement(el, value) {
    el.focus();
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      await clearAndWait(document, el);
      execCmd(document, "insertText", value);
      if (el.value !== value) {
        setNativeValue(el, value);
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new Event("blur", { bubbles: true }));
    } else {
      await clearAndWait(document, el);
      execCmd(document, "insertText", value);
      if (!el.textContent.trim()) {
        const dt = new DataTransfer();
        dt.setData("text/plain", value);
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }
      if (!el.textContent.trim()) {
        el.textContent = value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function findGenericEditor() {
    const nodes = [
      ...document.querySelectorAll("[contenteditable=true], textarea, .CodeMirror, .public-DraftEditor-content")
    ];
    return nodes.find((el) => isVisibleElement(el, 100, 50)) || null;
  }

  function findSameOriginIframeBody(minWidth, minHeight) {
    const ueditor = document.querySelector("iframe#ueditor_0");
    if (ueditor) {
      try {
        if (ueditor.contentDocument?.body?.isContentEditable) {
          return ueditor.contentDocument.body;
        }
      } catch {}
    }
    const iframe = [...document.querySelectorAll("iframe")].find((f) => {
      try {
        const b = f.contentDocument?.body;
        const rect = f.getBoundingClientRect();
        return b && b.isContentEditable && rect.width > minWidth && rect.height > minHeight;
      } catch {
        return false;
      }
    });
    return iframe?.contentDocument?.body || null;
  }

  function isTitleElement(el) {
    const label =
      (el.getAttribute("placeholder") || "") +
      (el.getAttribute("data-placeholder") || "") +
      (el.getAttribute("aria-label") || "");
    return /标题/i.test(label);
  }

  function isVisibleElement(el, minWidth, minHeight) {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return (
      rect.width > minWidth &&
      rect.height > minHeight &&
      style.display !== "none" &&
      style.visibility !== "hidden"
    );
  }

  function sortByAreaDesc(elements) {
    return [...elements].sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
  }

  function getEditorText(editor) {
    if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
      return editor.value || "";
    }
    return editor.textContent || "";
  }

  function setNativeValue(el, value) {
    const setter = Object.getOwnPropertyDescriptor(
      el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      "value"
    )?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  // 统一封装 execCommand，集中处理编辑器指令并避免各处重复出现废弃 API 提示
  function execCmd(doc, commandId, value = null) {
    const fn = doc && doc["execCommand"];
    return typeof fn === "function" ? fn.call(doc, commandId, false, value) : false;
  }

  async function clearAndWait(doc = document, target = null) {
    execCmd(doc, "selectAll");
    if (target && target.tagName !== "TEXTAREA" && target.tagName !== "INPUT") {
      // Lexical / ProseMirror 异步同步 DOM selection，全选后等待同步再删
      await sleep(100);
    }
    execCmd(doc, "delete");
    if (target && target.tagName !== "TEXTAREA" && target.tagName !== "INPUT" && getEditorText(target).trim()) {
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "deleteContentBackward",
          bubbles: true,
          cancelable: true
        })
      );
      if (getEditorText(target).trim()) {
        target.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Backspace",
            code: "Backspace",
            keyCode: 8,
            bubbles: true,
            cancelable: true
          })
        );
      }
    }
    await sleep(300);
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }
})();
