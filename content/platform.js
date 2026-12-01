// 平台页内容脚本：接收 background 指令，把 markdown 粘贴进编辑器
// 生效范围：见 manifest.json content_scripts 第二条 matches

(() => {
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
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
    // 微信公众号特殊处理：两段式（首页取 token 跳转 -> 编辑页穿透 iframe 粘贴）
    if (location.hostname === "mp.weixin.qq.com") {
      return doPasteWechat({ markdown, title, html });
    }

    // TODO: 从 config/platforms.js 把各平台 editorSelector 固化到这里，
    //       或改为 background 动态注入时带上 selector。先做通用兜底。
    const editor = findEditor();
    if (!editor) {
      return { ok: false, error: "未找到编辑器元素" };
    }

    editor.focus();

    // 如果是标题类输入框，先填标题（TODO: 各平台选择器）
    fillTitle(title);

    // 方案 1：优先构造 ClipboardEvent paste 注入（对 React 受控编辑器较友好）
    const pasted = dispatchPasteEvent(editor, markdown);
    if (pasted) return { ok: true, method: "paste-event" };

    // 方案 2：execCommand insertText（对 textarea/contenteditable 通用）
    const ok = insertTextFallback(editor, markdown);
    return ok ? { ok: true, method: "insertText" } : { ok: false, error: "粘贴失败" };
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

    // 标题：新编辑器 textarea[placeholder=请在这里输入标题]；老编辑器 #title
    if (title) {
      const titleEl = document.querySelector(
        'textarea[placeholder*="标题"], input[placeholder*="标题"], #title, [data-placeholder*="标题"]'
      );
      if (titleEl) {
        titleEl.focus();
        const short = title.slice(0, 64); // 公众号标题上限 64 字
        if (titleEl.tagName === "TEXTAREA" || titleEl.tagName === "INPUT") {
          setNativeValue(titleEl, short);
        } else {
          document.execCommand("selectAll", false, null);
          document.execCommand("insertText", false, short);
        }
      }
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
      return { ok: true, method: "wechat-html" };
    }

    // 纯文本兜底
    const dt = new DataTransfer();
    dt.setData("text/plain", markdown);
    body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    if (!body.textContent.trim()) {
      document.execCommand("insertText", false, markdown);
    }
    return { ok: true, method: "wechat-plain" };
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

  function fillTitle(title) {
    if (!title) return;
    const titleInput =
      document.querySelector("input[placeholder*='标题'], textarea[placeholder*='标题']");
    if (titleInput) {
      setNativeValue(titleInput, title);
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
