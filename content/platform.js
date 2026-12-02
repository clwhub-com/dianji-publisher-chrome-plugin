// 平台页内容脚本：接收 background 指令，把 markdown 粘贴进编辑器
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
      return true; // 异步 sendResponse
    }
    if (msg.type !== "PIPELINE_PASTE") return false;
    doPaste(msg)
      .then((r) => sendResponse(r))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true; // 异步 sendResponse
  });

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
  // 流程：清空编辑器旧内容 -> 填入 markdown -> 点「复制到公众号」-> 读回剪贴板里的富文本 HTML
  async function doFillWemd({ markdown }) {
    const editor = findWemdEditor();
    if (!editor) {
      return { ok: false, error: "未找到 wemd 编辑器" };
    }

    // 聚焦 -> 全选 -> 插入，一步完成「清空旧内容 + 填入新内容」
    editor.focus();
    document.execCommand("selectAll", false, null);
    document.execCommand("insertText", false, markdown);

    // 等编辑器渲染/预览更新
    await sleep(600);

    const btn = document.querySelector('button[aria-label="复制到公众号"]');
    if (!btn) {
      return { ok: false, error: '未找到 button[aria-label="复制到公众号"] 按钮' };
    }
    btn.click();

    // 等站点把富文本 HTML 写进系统剪贴板
    await sleep(1000);

    // 读回剪贴板（要 text/html，不是纯文本）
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
    // WeMD 基于 React，编辑器大概率是 CodeMirror6（.cm-content）或 contenteditable/textarea
    const candidates = document.querySelectorAll(
      ".cm-content, .cm-editor [contenteditable=true], textarea, [contenteditable=true]"
    );
    return [...candidates].find((el) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 200 && rect.height > 100 && style.display !== "none" && style.visibility !== "hidden";
    });
  }

  async function doPaste({ markdown, title, html }) {
    const resolvedTitle = extractTitleFromMarkdown(markdown) || title;

    // 微信公众号特殊处理：两段式（首页取 token 跳转 -> 编辑页穿透 iframe 粘贴）
    if (location.hostname === "mp.weixin.qq.com") {
      return doPasteWechat({ markdown, title: resolvedTitle, html });
    }

    // 博客园特殊处理：Angular SPA 需等编辑器渲染，且多为 textarea/CodeMirror，合成 paste 不会自动写值
    if (location.hostname === "i.cnblogs.com") {
      return doPasteCnblogs({ markdown, title: resolvedTitle });
    }

    // 知乎专栏特殊处理：Draft.js / ProseMirror 异步挂载，优先粘贴富文本 HTML
    if (location.hostname === "zhuanlan.zhihu.com") {
      return doPasteZhihu({ markdown, title: resolvedTitle, html });
    }

    // 掘金特殊处理：ByteMD (CodeMirror 5/6) 异步挂载，支持 Markdown
    if (location.hostname === "juejin.cn") {
      return doPasteJuejin({ markdown, title: resolvedTitle });
    }

    // 搜狐号特殊处理：Vue/React 富文本编辑器，优先走原生剪贴板粘贴内联样式 HTML
    if (location.hostname === "mp.sohu.com") {
      return doPasteSohu({ markdown, title: resolvedTitle, html });
    }

    // 百家号特殊处理：UEditor / React 富文本编辑器，优先走原生剪贴板粘贴内联样式 HTML
    if (location.hostname === "baijiahao.baidu.com") {
      return doPasteBaijiahao({ markdown, title: resolvedTitle, html });
    }

    // TODO: 从 config/platforms.js 把各平台 editorSelector 固化到这里，
    //       或改为 background 动态注入时带上 selector。先做通用兜底。
    const editor = findEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "未找到编辑器元素" };
    }

    // 先填标题，再聚焦正文编辑器，避免填标题抢走焦点
    fillTitle(resolvedTitle);

    editor.focus();

    // 方案 1：对于非 textarea/input 的富文本编辑器，先尝试 ClipboardEvent paste 并校验内容是否写入
    if (editor.tagName !== "TEXTAREA" && editor.tagName !== "INPUT") {
      const pasted = dispatchPasteEvent(editor, markdown);
      if (pasted && getEditorText(editor).trim().length > 0) {
        return { ok: true, method: "paste-event" };
      }
    }

    // 方案 2：execCommand insertText / CodeMirror.setValue / native value setter
    const ok = insertTextFallback(editor, markdown);
    return ok ? { ok: true, method: "insertText" } : { ok: false, error: "粘贴失败" };
  }

  // ==================== 博客园 ====================

  async function doPasteCnblogs({ markdown, title }) {
    // 先找正文编辑器（排除标题输入框）；Angular 页面加载完后编辑器可能还在异步挂载，未就绪时重试
    const editor = findCnblogsEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "博客园编辑器尚未就绪" };
    }

    // 先填标题
    fillTitle(title);

    // 再聚焦正文并写入 Markdown
    editor.focus();

    if (editor.tagName === "TEXTAREA") {
      document.execCommand("selectAll", false, null);
      document.execCommand("insertText", false, markdown);
      if (!editor.value.trim()) {
        setNativeValue(editor, markdown);
      }
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return editor.value.trim()
        ? { ok: true, method: "cnblogs-textarea" }
        : { ok: false, error: "博客园 textarea 写入失败" };
    }

    if (editor.classList.contains("CodeMirror") && editor.CodeMirror) {
      editor.CodeMirror.setValue(markdown);
      return { ok: true, method: "cnblogs-codemirror" };
    }

    if (editor.isContentEditable) {
      document.execCommand("selectAll", false, null);
      document.execCommand("insertText", false, markdown);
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
    // 1) 常见的 Markdown 编辑器（textarea / CodeMirror / CM6）
    const directCandidates = [
      ...document.querySelectorAll(
        "#md-editor, textarea[placeholder*='Markdown' i], textarea[formcontrolname='postBody'], .CodeMirror, .cm-content, [contenteditable=true], textarea"
      )
    ].filter((el) => {
      if (el.id === "post-title") return false;
      if (/标题/i.test(el.getAttribute("placeholder") || "")) return false;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 150 && rect.height > 80 && style.display !== "none" && style.visibility !== "hidden";
    });
    if (directCandidates.length > 0) {
      // 优先选择面积最大的编辑器元素
      return directCandidates.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return rb.width * rb.height - ra.width * ra.height;
      })[0];
    }

    // 2) 兜底：TinyMCE 等同源 iframe 编辑器
    const iframe = [...document.querySelectorAll("iframe")].find((f) => {
      try {
        const b = f.contentDocument?.body;
        const rect = f.getBoundingClientRect();
        return b && b.isContentEditable && rect.width > 150 && rect.height > 80;
      } catch {
        return false;
      }
    });
    return iframe?.contentDocument?.body || null;
  }

  // ==================== 知乎专栏 ====================

  async function doPasteZhihu({ markdown, title, html }) {
    const editor = findZhihuEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "知乎编辑器尚未就绪" };
    }

    // 先填标题（知乎标题上限 100 字）
    if (title) {
      const titleEl = findVisibleTitleElement();
      if (titleEl) {
        fillTitleElement(titleEl, title.slice(0, 100));
      }
    }

    editor.focus();
    await sleep(100);
    if (getEditorText(editor).trim()) {
      document.execCommand("selectAll", false, null);
      document.execCommand("delete", false, null);
      await sleep(50);
    }

    if (html) {
      const tmp = document.createElement("div");
      tmp.innerHTML = html;
      const plainText = tmp.textContent || "";

      // 优先走真实系统剪贴板 + 原生 execCommand("paste")，与手动 Cmd+V 行为完全一致
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([plainText], { type: "text/plain" })
          })
        ]);
        editor.focus();
        await sleep(80);
        const nativeOk = document.execCommand("paste");
        await sleep(600);
        if (nativeOk || getEditorText(editor).trim()) {
          console.log("[dianji] 知乎通过原生剪贴板 paste 写入成功, nativeOk=", nativeOk);
          return { ok: true, method: "zhihu-native-paste" };
        }
      } catch (err) {
        console.warn("[dianji] 知乎原生剪贴板 paste 失败，尝试合成事件兜底:", err);
      }

      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", plainText);

      editor.focus();
      await sleep(80);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      await sleep(800);

      if (getEditorText(editor).trim()) {
        console.log("[dianji] 知乎通过 paste-event 写入成功");
        return { ok: true, method: "zhihu-paste-event" };
      }

      document.execCommand("insertHTML", false, html);
      await sleep(300);
      if (getEditorText(editor).trim()) {
        console.log("[dianji] 知乎通过 execCommand insertHTML 写入成功");
        return { ok: true, method: "zhihu-execCommand-insertHTML" };
      }

      editor.innerHTML = html;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      console.log("[dianji] 知乎通过 innerHTML 兜底写入");
      return getEditorText(editor).trim()
        ? { ok: true, method: "zhihu-innerHTML" }
        : { ok: false, error: "知乎富文本 HTML 写入失败" };
    }

    const dt = new DataTransfer();
    dt.setData("text/plain", markdown);
    editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(150);

    if (!getEditorText(editor).trim()) {
      document.execCommand("insertText", false, markdown);
    }
    return getEditorText(editor).trim()
      ? { ok: true, method: "zhihu-plain" }
      : { ok: false, error: "知乎正文写入失败" };
  }

  function findZhihuEditor() {
    const candidates = [
      ...document.querySelectorAll(
        '.public-DraftEditor-content, .ProseMirror, .DraftEditor-editorContainer [contenteditable], [contenteditable="true"], [contenteditable=""]'
      )
    ].filter((el) => {
      const label =
        (el.getAttribute("placeholder") || "") +
        (el.getAttribute("data-placeholder") || "") +
        (el.getAttribute("aria-label") || "");
      if (/标题/i.test(label)) return false;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      // 空编辑器时 Draft.js / ProseMirror 自身高度往往只有单行（约 20~40px），不能卡 > 80px
      return rect.width > 150 && rect.height > 16 && style.display !== "none" && style.visibility !== "hidden";
    });
    return candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    })[0] || null;
  }

  // ==================== 掘金 ====================

  async function doPasteJuejin({ markdown, title }) {
    const editor = findJuejinEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "掘金编辑器尚未就绪" };
    }

    fillTitle(title);

    // CodeMirror 5 的实际输入载体是内部的 textarea 或 .CodeMirror-code[contenteditable]
    const target =
      editor.classList.contains("CodeMirror")
        ? editor.querySelector("textarea, .CodeMirror-code[contenteditable=true]") || editor
        : editor;

    target.focus();
    document.execCommand("selectAll", false, null);
    document.execCommand("delete", false, null);

    const dt = new DataTransfer();
    dt.setData("text/plain", markdown);
    target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(150);

    const currentText = (editor.innerText || editor.textContent || editor.value || "").trim();
    if (!currentText) {
      document.execCommand("insertText", false, markdown);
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
    ].filter((el) => {
      if (/标题/i.test(el.getAttribute("placeholder") || "")) return false;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 150 && rect.height > 50 && style.display !== "none" && style.visibility !== "hidden";
    });
    return candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    })[0] || null;
  }

  // ==================== 搜狐号 ====================

  async function doPasteSohu({ markdown, title, html }) {
    const editor = findSohuEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "搜狐号编辑器尚未就绪" };
    }

    // 先填标题
    fillTitle(title);

    const doc = editor.ownerDocument || document;
    editor.focus();
    await sleep(100);
    if (getEditorText(editor).trim()) {
      doc.execCommand("selectAll", false, null);
      doc.execCommand("delete", false, null);
      await sleep(50);
    }

    if (html) {
      const tmp = document.createElement("div");
      tmp.innerHTML = html;
      const plainText = tmp.textContent || "";

      // 优先走真实系统剪贴板 + 原生 execCommand("paste")
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([plainText], { type: "text/plain" })
          })
        ]);
        editor.focus();
        await sleep(80);
        const nativeOk = doc.execCommand("paste");
        await sleep(600);
        if (nativeOk || getEditorText(editor).trim()) {
          console.log("[dianji] 搜狐号通过原生剪贴板 paste 写入成功, nativeOk=", nativeOk);
          return { ok: true, method: "sohu-native-paste" };
        }
      } catch (err) {
        console.warn("[dianji] 搜狐号原生剪贴板 paste 失败，尝试合成事件兜底:", err);
      }

      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", plainText);

      editor.focus();
      await sleep(80);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      await sleep(600);

      if (getEditorText(editor).trim()) {
        console.log("[dianji] 搜狐号通过 paste-event 写入成功");
        return { ok: true, method: "sohu-paste-event" };
      }

      doc.execCommand("insertHTML", false, html);
      await sleep(300);
      if (getEditorText(editor).trim()) {
        console.log("[dianji] 搜狐号通过 execCommand insertHTML 写入成功");
        return { ok: true, method: "sohu-execCommand-insertHTML" };
      }

      editor.innerHTML = html;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      return getEditorText(editor).trim()
        ? { ok: true, method: "sohu-innerHTML" }
        : { ok: false, error: "搜狐号富文本 HTML 写入失败" };
    }

    const dt = new DataTransfer();
    dt.setData("text/plain", markdown);
    editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(150);

    if (!getEditorText(editor).trim()) {
      doc.execCommand("insertText", false, markdown);
    }
    return getEditorText(editor).trim()
      ? { ok: true, method: "sohu-plain" }
      : { ok: false, error: "搜狐号正文写入失败" };
  }

  function findSohuEditor() {
    // 1) 主文档中的富文本编辑器（ProseMirror / Quill / WangEditor / contenteditable）
    const directCandidates = [
      ...document.querySelectorAll(
        '.ProseMirror, .ql-editor, .w-e-text, .public-DraftEditor-content, [contenteditable="true"], [contenteditable=""]'
      )
    ].filter((el) => {
      const label =
        (el.getAttribute("placeholder") || "") +
        (el.getAttribute("data-placeholder") || "") +
        (el.getAttribute("aria-label") || "");
      if (/标题/i.test(label)) return false;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 150 && rect.height > 16 && style.display !== "none" && style.visibility !== "hidden";
    });
    if (directCandidates.length > 0) {
      return directCandidates.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return rb.width * rb.height - ra.width * ra.height;
      })[0];
    }

    // 2) 兜底：UEditor / TinyMCE 等同源 iframe 编辑器
    const iframe = document.querySelector("iframe#ueditor_0")
      || [...document.querySelectorAll("iframe")].find((f) => {
        try {
          const b = f.contentDocument?.body;
          const rect = f.getBoundingClientRect();
          return b && b.isContentEditable && rect.width > 150 && rect.height > 40;
        } catch {
          return false;
        }
      });
    return iframe?.contentDocument?.body || null;
  }

  // ==================== 百家号 ====================

  async function doPasteBaijiahao({ markdown, title, html }) {
    const editor = findBaijiahaoEditor();
    if (!editor) {
      return { ok: false, retry: true, error: "百家号编辑器尚未就绪" };
    }

    // 先填标题（百家号标题上限 64 字，标题框为 Lexical 富文本编辑器）
    let titleFilled = !title;
    if (title) {
      const titleEl = findBaijiahaoTitleElement(editor);
      if (titleEl) {
        const short = title.slice(0, 64);
        titleEl.focus();
        await sleep(80);
        if (titleEl.tagName === "TEXTAREA" || titleEl.tagName === "INPUT") {
          fillTitleElement(titleEl, short);
        } else {
          // 标题是 Lexical 富文本编辑器，会持久化恢复上次的标题。
          // 直接派发 paste 时 Lexical 内部 selection 尚未同步成全选，新标题会拼接到旧标题后，
          // 因此先全选旧标题、等 Lexical 从 DOM 同步 selection，再用 insertText 覆盖。
          document.execCommand("selectAll", false, null);
          await sleep(120);

          titleEl.dispatchEvent(new InputEvent("input", {
            data: short,
            inputType: "insertText",
            bubbles: true,
            cancelable: true
          }));
          await sleep(120);

          // 兜底：仍残留旧标题则全选删除后重填
          if (getElementText(titleEl).trim() !== short) {
            document.execCommand("selectAll", false, null);
            await sleep(80);
            document.execCommand("delete", false, null);
            await sleep(50);
            document.execCommand("insertText", false, short);
            await sleep(80);
          }
        }
        titleFilled = getElementText(titleEl).trim().length > 0;
      } else {
        console.warn("[dianji] 未找到百家号标题输入框");
      }
    }

    const doc = editor.ownerDocument || document;
    editor.focus();
    await sleep(100);
    if (getEditorText(editor).trim()) {
      doc.execCommand("selectAll", false, null);
      doc.execCommand("delete", false, null);
      await sleep(50);
    }

    if (html) {
      const tmp = document.createElement("div");
      tmp.innerHTML = html;
      const plainText = tmp.textContent || "";

      // 优先走真实系统剪贴板 + 原生 execCommand("paste")
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([html], { type: "text/html" }),
            "text/plain": new Blob([plainText], { type: "text/plain" })
          })
        ]);
        editor.focus();
        await sleep(80);
        const nativeOk = doc.execCommand("paste");
        await sleep(600);
        if (nativeOk || getEditorText(editor).trim()) {
          console.log("[dianji] 百家号通过原生剪贴板 paste 写入成功, nativeOk=", nativeOk);
          return { ok: true, method: "baijiahao-native-paste" };
        }
      } catch (err) {
        console.warn("[dianji] 百家号原生剪贴板 paste 失败，尝试合成事件兜底:", err);
      }

      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", plainText);

      editor.focus();
      await sleep(80);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      await sleep(600);

      if (getEditorText(editor).trim()) {
        console.log("[dianji] 百家号通过 paste-event 写入成功");
        return { ok: true, method: "baijiahao-paste-event" };
      }

      doc.execCommand("insertHTML", false, html);
      await sleep(300);
      if (getEditorText(editor).trim()) {
        console.log("[dianji] 百家号通过 execCommand insertHTML 写入成功");
        return { ok: true, method: "baijiahao-execCommand-insertHTML" };
      }

      editor.innerHTML = html;
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      return getEditorText(editor).trim()
        ? { ok: true, method: "baijiahao-innerHTML" }
        : { ok: false, error: "百家号富文本 HTML 写入失败" };
    }

    const dt = new DataTransfer();
    dt.setData("text/plain", markdown);
    editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    await sleep(150);

    if (!getEditorText(editor).trim()) {
      doc.execCommand("insertText", false, markdown);
    }
    return getEditorText(editor).trim()
      ? { ok: true, method: "baijiahao-plain" }
      : { ok: false, error: "百家号正文写入失败" };
  }

  function findBaijiahaoEditor() {
    // 1) 优先查找 UEditor / 同源 iframe 编辑器（百家号常用 UEditor）
    const iframe = document.querySelector("iframe#ueditor_0")
      || [...document.querySelectorAll("iframe")].find((f) => {
        try {
          const b = f.contentDocument?.body;
          const rect = f.getBoundingClientRect();
          return b && b.isContentEditable && rect.width > 150 && rect.height > 40;
        } catch {
          return false;
        }
      });
    if (iframe) return iframe.contentDocument?.body || null;

    // 2) 兜底：主文档中的 ProseMirror / contenteditable 富文本编辑器（排除标题框）
    const directCandidates = [
      ...document.querySelectorAll(
        '.ProseMirror, .ql-editor, [contenteditable="true"], [contenteditable=""]'
      )
    ].filter((el) => {
      if (el.closest('[data-testid="news-title-input"]')) return false;
      const label =
        (el.getAttribute("placeholder") || "") +
        (el.getAttribute("data-placeholder") || "") +
        (el.getAttribute("aria-label") || "");
      if (/标题/i.test(label)) return false;
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 150 && rect.height > 16 && style.display !== "none" && style.visibility !== "hidden";
    });
    return directCandidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    })[0] || null;
  }

  function findBaijiahaoTitleElement(bodyEditor) {
    // 1) 百家号新版 Lexical 标题框（优先级最高，避免命中里面的隐藏 simulator textarea）
    const lexicalTitle = document.querySelector(
      '[data-testid="news-title-input"] [contenteditable="true"], [data-testid="news-title-input"] [data-lexical-editor="true"]'
    );
    if (lexicalTitle) return lexicalTitle;

    const basic = findVisibleTitleElement();
    if (basic) return basic;

    // 2) 兜底：其他含 title 类名/ID 的可见输入元素（排除 simulator）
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
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 120 && r.height > 16 && s.display !== "none" && s.visibility !== "hidden";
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

  function getEditorText(editor) {
    if (editor.tagName === "TEXTAREA" || editor.tagName === "INPUT") {
      return editor.value || "";
    }
    if (editor.classList.contains("CodeMirror") && editor.CodeMirror) {
      return editor.CodeMirror.getValue() || "";
    }
    return editor.textContent || "";
  }

  // ==================== 微信公众号 ====================

  // 编辑页 URL 形如 /cgi-bin/appmsg?...&token=xxx（token 动态生成，无法预知）
  function isWechatEditPage() {
    return /cgi-bin\/appmsg/.test(location.pathname + location.search) && /token=\d+/.test(location.search);
  }

  async function doPasteWechat({ markdown, title, html }) {
    // 跳转/导航全部由 background 负责（从首页 URL 提取 token 后直接 update 到编辑页）。
    // 这里只负责：还没到编辑页时让 background 稍后重发；到了编辑页就填标题+粘贴正文。
    if (!isWechatEditPage()) {
      return { ok: false, retry: true, error: "尚未进入公众号编辑页" };
    }

    // 标题：新编辑器 textarea[placeholder=请在这里输入标题] / contenteditable；老编辑器 #title
    let titleFilled = !title;
    if (title) {
      const titleEl = findVisibleTitleElement();
      if (!titleEl) {
        return { ok: false, retry: true, error: "公众号标题输入框尚未就绪" };
      }
      const short = title.slice(0, 64); // 公众号标题上限 64 字
      fillTitleElement(titleEl, short);
      titleFilled = getElementText(titleEl).trim().length > 0;
    }

    // 正文
    const body = findWechatBody();
    // 编辑器渲染比页面加载慢：未就绪时让 background 稍后重发
    if (!body || !body.isContentEditable) {
      return { ok: false, retry: true, error: "公众号编辑器正文未就绪" };
    }

    // 先清空正文（复用草稿时可能留有旧内容）
    body.focus();
    document.execCommand("selectAll", false, null);
    document.execCommand("delete", false, null);

    // 优先粘贴 wemd 排版出的带样式 HTML；否则退回纯文本 markdown
    if (html) {
      const dt = new DataTransfer();
      dt.setData("text/html", html);
      dt.setData("text/plain", markdown);
      body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      // 兜底：合成 paste 事件没被编辑器接收时，直接写 innerHTML
      if (!body.textContent.trim()) {
        body.innerHTML = html;
        body.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return { ok: true, method: "wechat-html", titleFilled };
    }

    // 纯文本兜底
    const dt = new DataTransfer();
    dt.setData("text/plain", markdown);
    body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    if (!body.textContent.trim()) {
      document.execCommand("insertText", false, markdown);
    }
    return { ok: true, method: "wechat-plain", titleFilled };
  }

  // 正文编辑器查找：UEditor iframe（同源）优先；新编辑器不用 iframe，
  // 取面积最大的可见 contenteditable（标题小、正文大）
  function findWechatBody() {
    const iframe = document.querySelector("iframe#ueditor_0")
      || [...document.querySelectorAll("iframe")].find((f) => {
        try {
          const b = f.contentDocument?.body;
          return b && b.isContentEditable;
        } catch { return false; }
      });
    if (iframe) return iframe.contentDocument?.body;

    const nodes = [...document.querySelectorAll("[contenteditable=true]")].filter((el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 100 && r.height > 40 && s.display !== "none" && s.visibility !== "hidden";
    });
    return nodes.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    })[0];
  }

  function findEditor() {
    // 通用兜底：可见的 contenteditable / textarea / CodeMirror
    const nodes = [
      ...document.querySelectorAll(
        "[contenteditable=true], textarea, .CodeMirror, .public-DraftEditor-content"
      )
    ];
    return nodes.find((el) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 100 && rect.height > 50 && style.display !== "none" && style.visibility !== "hidden";
    });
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
      '#title',
      '#post-title',
      '[data-placeholder*="标题"]',
      '[placeholder*="标题"]',
      '[aria-label*="标题"]',
      'input[formcontrolname="title"]',
      'input[name*="Title" i]'
    ];
    const candidates = [...document.querySelectorAll(selectors.join(", "))];
    const visible = candidates.find((el) => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return rect.width > 50 && rect.height > 10 && style.display !== "none" && style.visibility !== "hidden";
    });
    return visible || candidates[0] || null;
  }

  function getElementText(el) {
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      return el.value || "";
    }
    return el.textContent || "";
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
      document.execCommand("selectAll", false, null);
      document.execCommand("insertText", false, value);
      if (el.value !== value) {
        setNativeValue(el, value);
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new Event("blur", { bubbles: true }));
    } else {
      document.execCommand("selectAll", false, null);
      document.execCommand("insertText", false, value);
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

  function dispatchPasteEvent(editor, text) {
    try {
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      editor.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      return true;
    } catch (err) {
      console.warn("[dianji] dispatchPasteEvent 失败:", err);
      return false;
    }
  }

  function insertTextFallback(editor, text) {
    try {
      editor.focus();
      if (editor.classList.contains("CodeMirror")) {
        const cm = editor.CodeMirror;
        if (cm) {
          cm.setValue(text); // TODO: 是追加还是覆盖，按平台习惯调整
          return true;
        }
      }
      document.execCommand("selectAll", false, null);
      return document.execCommand("insertText", false, text);
    } catch (err) {
      console.warn("[dianji] insertTextFallback 失败:", err);
      return false;
    }
  }

  function setNativeValue(el, value) {
    const setter = Object.getOwnPropertyDescriptor(
      el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      "value"
    )?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }
})();
