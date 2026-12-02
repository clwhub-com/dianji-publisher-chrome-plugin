// 平台页内容脚本：接收 background 指令，把 Markdown / 内联样式 HTML 粘贴进各平台编辑器
// 生效范围：见 manifest.json content_scripts 第二条 matches

(() => {
  if (window.__dianji_platform_injected__) return;
  window.__dianji_platform_injected__ = true;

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

  // ==================== WeMD 排版预处理 ====================

  async function doFillWemd({ markdown }) {
    const editor = findWemdEditor();
    if (!editor) {
      return { ok: false, error: "未找到 wemd 编辑器" };
    }

    editor.focus();
    execCmd(document, "selectAll");
    execCmd(document, "insertText", markdown);

    await sleep(600);

    const btn = document.querySelector('button[aria-label="复制到公众号"]');
    if (!btn) {
      return { ok: false, error: '未找到 button[aria-label="复制到公众号"] 按钮' };
    }
    btn.click();

    await sleep(1000);

    try {
      const items = await navigator.clipboard.read();
      for (const item of items) {
        if (item.types.includes("text/html")) {
          const blob = await item.getType("text/html");
          return { ok: true, html: await blob.text() };
        }
      }
      return { ok: false, error: "剪贴板中没有 HTML（wemd 复制可能失败）" };
    } catch (err) {
      return { ok: false, error: "读取剪贴板失败: " + String(err) };
    }
  }

  function findWemdEditor() {
    const candidates = document.querySelectorAll(
      ".cm-content, .cm-editor [contenteditable=true], textarea, [contenteditable=true]"
    );
    return [...candidates].find((el) => isVisibleElement(el, 200, 100)) || null;
  }

  // ==================== 粘贴分发入口 ====================

  async function doPaste({ markdown, title, html }) {
    // 工作台传入的标题优先，其次才从 Markdown 自动提取
    const resolvedTitle = title || extractTitleFromMarkdown(markdown);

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
      default:
        return doPasteGeneric({ markdown, title: resolvedTitle });
    }
  }

  async function doPasteGeneric({ markdown, title }) {
    const editor = findGenericEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "未找到编辑器元素" };
    }

    fillTitle(title);
    editor.focus();

    if (editor.tagName !== "TEXTAREA" && editor.tagName !== "INPUT") {
      const dt = new DataTransfer();
      dt.setData("text/plain", markdown);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      if (getEditorText(editor).trim().length > 0) {
        return { ok: true, method: "paste-event" };
      }
    }

    execCmd(document, "selectAll");
    const ok = execCmd(document, "insertText", markdown);
    return ok ? { ok: true, method: "insertText" } : { ok: false, error: "粘贴失败" };
  }

  // ==================== 各平台适配器 ====================

  async function doPasteCnblogs({ markdown, title }) {
    const editor = findCnblogsEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "博客园编辑器尚未就绪" };
    }

    fillTitle(title);
    editor.focus();

    if (editor.tagName === "TEXTAREA") {
      execCmd(document, "selectAll");
      execCmd(document, "insertText", markdown);
      if (!editor.value.trim()) {
        setNativeValue(editor, markdown);
      }
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return editor.value.trim()
        ? { ok: true, method: "cnblogs-textarea" }
        : { ok: false, error: "博客园 textarea 写入失败" };
    }

    if (editor.isContentEditable) {
      execCmd(document, "selectAll");
      execCmd(document, "insertText", markdown);
      if (!editor.textContent.trim()) {
        const dt = new DataTransfer();
        dt.setData("text/plain", markdown);
        editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }
      if (!editor.textContent.trim()) {
        editor.textContent = markdown;
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return editor.textContent.trim()
        ? { ok: true, method: "cnblogs-contenteditable" }
        : { ok: false, error: "博客园富文本编辑器写入失败" };
    }

    return { ok: false, error: "不支持的博客园编辑器类型: " + editor.tagName };
  }

  function findCnblogsEditor() {
    const directCandidates = [
      ...document.querySelectorAll(
        "#md-editor, textarea[placeholder*='Markdown' i], textarea[formcontrolname='postBody'], .CodeMirror, .cm-content, [contenteditable=true], textarea"
      )
    ].filter((el) => {
      if (el.id === "post-title" || isTitleElement(el)) return false;
      return isVisibleElement(el, 150, 80);
    });
    if (directCandidates.length > 0) {
      return sortByAreaDesc(directCandidates)[0];
    }
    return findSameOriginIframeBody(150, 80);
  }

  async function doPasteCsdn({ markdown, title }) {
    const editor = findCsdnEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "CSDN 编辑器尚未就绪" };
    }

    // 标题：input，placeholder「请输入文章标题」，上限 100 字符
    if (title) {
      const titleEl = findVisibleTitleElement();
      if (titleEl) fillTitleElement(titleEl, title.slice(0, 100));
    }

    editor.focus();

    // CSDN 正文为 cledit 编辑器（contenteditable pre），Markdown 源码模式
    if (editor.tagName === "TEXTAREA") {
      execCmd(document, "selectAll");
      execCmd(document, "insertText", markdown);
      if (!editor.value.trim()) {
        setNativeValue(editor, markdown);
      }
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return editor.value.trim()
        ? { ok: true, method: "csdn-textarea" }
        : { ok: false, error: "CSDN textarea 写入失败" };
    }

    execCmd(document, "selectAll");
    execCmd(document, "delete");
    execCmd(document, "insertText", markdown);
    if (!getEditorText(editor).trim()) {
      const dt = new DataTransfer();
      dt.setData("text/plain", markdown);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }
    if (!getEditorText(editor).trim()) {
      editor.textContent = markdown;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return getEditorText(editor).trim()
      ? { ok: true, method: "csdn-cledit" }
      : { ok: false, error: "CSDN 正文写入失败" };
  }

  function findCsdnEditor() {
    const directCandidates = [
      ...document.querySelectorAll(
        'pre[contenteditable="true"], .cledit-section, .editor [contenteditable="true"], [contenteditable="true"], textarea'
      )
    ].filter((el) => {
      if (el.id === "article-title" || isTitleElement(el)) return false;
      return isVisibleElement(el, 150, 80);
    });
    if (directCandidates.length > 0) {
      return sortByAreaDesc(directCandidates)[0];
    }
    return findSameOriginIframeBody(150, 80);
  }

  async function doPasteJuejin({ markdown, title }) {
    const editor = findJuejinEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "掘金编辑器尚未就绪" };
    }

    fillTitle(title);

    // CodeMirror 5 的实际输入载体是内部的 textarea 或 .CodeMirror-code[contenteditable]
    const target = editor.classList.contains("CodeMirror")
      ? editor.querySelector("textarea, .CodeMirror-code[contenteditable=true]") || editor
      : editor;

    target.focus();
    execCmd(document, "selectAll");
    execCmd(document, "delete");

    const dt = new DataTransfer();
    dt.setData("text/plain", markdown);
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(150);

    const currentText = (editor.innerText || editor.textContent || editor.value || "").trim();
    if (!currentText) {
      execCmd(document, "insertText", markdown);
      await sleep(100);
    }

    const finalText = (editor.innerText || editor.textContent || editor.value || "").trim();
    return finalText
      ? { ok: true, method: "juejin-markdown" }
      : { ok: false, error: "掘金正文写入失败" };
  }

  function findJuejinEditor() {
    const candidates = [
      ...document.querySelectorAll(
        ".bytemd-editor .CodeMirror, .bytemd-editor .cm-content, .CodeMirror, .cm-content, textarea"
      )
    ].filter((el) => !isTitleElement(el) && isVisibleElement(el, 150, 50));
    return sortByAreaDesc(candidates)[0] || null;
  }

  async function doPasteZhihu({ markdown, title, html }) {
    const editor = findZhihuEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "知乎编辑器尚未就绪" };
    }

    if (title) {
      const titleEl = findVisibleTitleElement();
      if (titleEl) fillTitleElement(titleEl, title.slice(0, 100));
    }

    return pasteRichHtml(editor, { html, markdown, label: "zhihu", platformName: "知乎" });
  }

  function findZhihuEditor() {
    const candidates = [
      ...document.querySelectorAll(
        '.public-DraftEditor-content, .ProseMirror, .DraftEditor-editorContainer [contenteditable], [contenteditable="true"], [contenteditable=""]'
      )
    ].filter((el) => !isTitleElement(el) && isVisibleElement(el, 150, 16));
    return sortByAreaDesc(candidates)[0] || null;
  }

  async function doPasteSohu({ markdown, title, html }) {
    const editor = findSohuEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "搜狐号编辑器尚未就绪" };
    }

    fillTitle(title);
    return pasteRichHtml(editor, { html, markdown, label: "sohu", platformName: "搜狐号" });
  }

  function findSohuEditor() {
    const directCandidates = [
      ...document.querySelectorAll(
        '.ProseMirror, .ql-editor, .w-e-text, .public-DraftEditor-content, [contenteditable="true"], [contenteditable=""]'
      )
    ].filter((el) => !isTitleElement(el) && isVisibleElement(el, 150, 16));
    if (directCandidates.length > 0) {
      return sortByAreaDesc(directCandidates)[0];
    }
    return findSameOriginIframeBody(150, 40);
  }

  async function doPasteToutiao({ markdown, title, html }) {
    const editor = findToutiaoEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "头条编辑器尚未就绪" };
    }

    // 标题：textarea（placeholder「请输入文章标题(2~30个字)」），上限 30 字
    if (title) {
      const titleEl = findVisibleTitleElement();
      if (titleEl) fillTitleElement(titleEl, title.slice(0, 30));
    }

    const result = await pasteRichHtml(editor, { html, markdown, label: "toutiao", platformName: "头条" });
    // 头条 Syllepsis(ProseMirror) 粘贴大段内容后会把插入片段置为选中态（蓝底全选），
    // 这里主动收起选区、让光标落在末尾，避免后续误输入替换整篇
    collapseSelectionToEnd(editor);
    return result;
  }

  function findToutiaoEditor() {
    // 头条正文为 ProseMirror 富文本编辑器
    const directCandidates = [
      ...document.querySelectorAll(
        '.ProseMirror, div[contenteditable="true"][data-placeholder], .editor-content[contenteditable="true"], [contenteditable="true"], [contenteditable=""]'
      )
    ].filter((el) => !isTitleElement(el) && isVisibleElement(el, 150, 16));
    if (directCandidates.length > 0) {
      return sortByAreaDesc(directCandidates)[0];
    }
    return findSameOriginIframeBody(150, 40);
  }

  async function doPasteDouyin({ markdown, title, html }) {
    const editor = findDouyinEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "抖音编辑器尚未就绪" };
    }

    // 标题：input，上限 30 字
    if (title) {
      const titleEl = findVisibleTitleElement();
      if (titleEl) fillTitleElement(titleEl, title.slice(0, 30));
    }

    const result = await pasteRichHtml(editor, { html, markdown, label: "douyin", platformName: "抖音" });
    // 抖音正文同为字节系富文本编辑器，粘贴后可能自带选中态，统一收起为末尾光标
    collapseSelectionToEnd(editor);
    return result;
  }

  function findDouyinEditor() {
    // 抖音文章正文：字节自研富文本编辑器（editor-kit / ProseMirror 系）
    const directCandidates = [
      ...document.querySelectorAll(
        '.ProseMirror, .editor-kit-outer-container [contenteditable="true"], .outerdocbody [contenteditable="true"], div[contenteditable="true"], [contenteditable="true"], [contenteditable=""]'
      )
    ].filter((el) => !isTitleElement(el) && isVisibleElement(el, 150, 16));
    if (directCandidates.length > 0) {
      return sortByAreaDesc(directCandidates)[0];
    }
    return findSameOriginIframeBody(150, 40);
  }

  async function doPasteBaijiahao({ markdown, title, html }) {
    const editor = findBaijiahaoEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "百家号编辑器尚未就绪" };
    }

    if (title) {
      const titleEl = findBaijiahaoTitleElement(editor);
      if (titleEl) {
        const short = title.slice(0, 64);
        if (titleEl.tagName === "TEXTAREA" || titleEl.tagName === "INPUT") {
          fillTitleElement(titleEl, short);
        } else {
          await fillLexicalTitle(titleEl, short);
        }
      } else {
        console.warn("[dianji] 未找到百家号标题输入框");
      }
    }

    return pasteRichHtml(editor, { html, markdown, label: "baijiahao", platformName: "百家号" });
  }

  function findBaijiahaoEditor() {
    const iframeBody = findSameOriginIframeBody(150, 40);
    if (iframeBody) return iframeBody;

    const directCandidates = [
      ...document.querySelectorAll('.ProseMirror, .ql-editor, [contenteditable="true"], [contenteditable=""]')
    ].filter((el) => {
      if (el.closest('[data-testid="news-title-input"]') || isTitleElement(el)) return false;
      return isVisibleElement(el, 150, 16);
    });
    return sortByAreaDesc(directCandidates)[0] || null;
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
      fillTitleElement(titleEl, title.slice(0, 64));
      titleFilled = getEditorText(titleEl).trim().length > 0;
    }

    const body = findWechatBody();
    if (!body || !body.isContentEditable) {
      return { ok: false, retry: true, error: "公众号编辑器正文未就绪" };
    }

    const doc = body.ownerDocument || document;
    body.focus();
    execCmd(doc, "selectAll");
    execCmd(doc, "delete");

    if (html) {
      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", markdown);
      body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      if (!body.textContent.trim()) {
        body.innerHTML = html;
        body.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return { ok: true, method: "wechat-html", titleFilled };
    }

    const dt = new DataTransfer();
    dt.setData("text/plain", markdown);
    body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    if (!body.textContent.trim()) {
      execCmd(doc, "insertText", markdown);
    }
    return { ok: true, method: "wechat-plain", titleFilled };
  }

  function findWechatBody() {
    const iframeBody = findSameOriginIframeBody(100, 40);
    if (iframeBody) return iframeBody;

    const nodes = [...document.querySelectorAll("[contenteditable=true]")].filter((el) =>
      isVisibleElement(el, 100, 40)
    );
    return sortByAreaDesc(nodes)[0] || null;
  }

  // ==================== 公共富文本粘贴引擎 ====================

  async function pasteRichHtml(editor, { html, markdown, label, platformName }) {
    const doc = editor.ownerDocument || document;
    editor.focus();
    await sleep(100);
    if (getEditorText(editor).trim()) {
      execCmd(doc, "selectAll");
      execCmd(doc, "delete");
      await sleep(50);
    }

    if (html) {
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
        if (nativeOk || getEditorText(editor).trim()) {
          console.log(`[dianji] ${platformName}通过原生剪贴板 paste 写入成功, nativeOk=`, nativeOk);
          return { ok: true, method: `${label}-native-paste` };
        }
      } catch (err) {
        console.warn(`[dianji] ${platformName}原生剪贴板 paste 失败，尝试合成事件兜底:`, err);
      }

      // 2) 合成 ClipboardEvent("paste")
      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", plainText);
      editor.focus();
      await sleep(80);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      await sleep(600);
      if (getEditorText(editor).trim()) {
        console.log(`[dianji] ${platformName}通过 paste-event 写入成功`);
        return { ok: true, method: `${label}-paste-event` };
      }

      // 3) insertHTML 兜底
      execCmd(doc, "insertHTML", html);
      await sleep(300);
      if (getEditorText(editor).trim()) {
        console.log(`[dianji] ${platformName}通过 execCommand insertHTML 写入成功`);
        return { ok: true, method: `${label}-execCommand-insertHTML` };
      }

      // 4) innerHTML 最终兜底
      editor.innerHTML = html;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      return getEditorText(editor).trim()
        ? { ok: true, method: `${label}-innerHTML` }
        : { ok: false, error: `${platformName}富文本 HTML 写入失败` };
    }

    const dt = new DataTransfer();
    dt.setData("text/plain", markdown);
    editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(150);

    if (!getEditorText(editor).trim()) {
      execCmd(doc, "insertText", markdown);
    }
    return getEditorText(editor).trim()
      ? { ok: true, method: `${label}-plain` }
      : { ok: false, error: `${platformName}正文写入失败` };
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
      console.warn("[dianji] 收起选区失败:", err);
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
      await sleep(50);
      execCmd(document, "insertText", short);
      await sleep(80);
    }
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

  function fillTitle(title) {
    if (!title) return;
    const titleInput = findVisibleTitleElement();
    if (titleInput) {
      fillTitleElement(titleInput, title);
    }
  }

  function fillTitleElement(el, value) {
    el.focus();
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      execCmd(document, "selectAll");
      execCmd(document, "insertText", value);
      if (el.value !== value) {
        setNativeValue(el, value);
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new Event("blur", { bubbles: true }));
    } else {
      execCmd(document, "selectAll");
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

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }
})();
