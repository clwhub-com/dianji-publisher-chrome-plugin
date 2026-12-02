// 博客页内容脚本：注入右下角「发布流水线」按钮
// 生效范围：https://growth.clwhub.com/blog/*

(async () => {
  // 防止重复注入
  if (window.__dianji_pipeline_injected__) return;
  window.__dianji_pipeline_injected__ = true;

  // 已在 growth.clwhub.com/blog/* 文章页实测确认：
  // 按钮为图标按钮，无文本内容，靠 aria-label / title 定位
  const COPY_MARKDOWN_SELECTOR = 'button[aria-label="复制 Markdown"]';

  createFloatingButton();
  chrome.runtime.onMessage.addListener(handleMessage);

  function createFloatingButton() {
    const btn = document.createElement("div");
    btn.id = "dianji-pipeline-btn";
    btn.textContent = "🚀 发布流水线";
    Object.assign(btn.style, {
      position: "fixed",
      right: "24px",
      bottom: "24px",
      zIndex: "999999",
      padding: "12px 20px",
      borderRadius: "999px",
      background: "linear-gradient(135deg, #6366f1, #8b5cf6)",
      color: "#fff",
      fontSize: "14px",
      fontWeight: "600",
      cursor: "pointer",
      boxShadow: "0 4px 16px rgba(99, 102, 241, 0.4)",
      userSelect: "none",
      transition: "transform .15s ease"
    });
    btn.addEventListener("mouseenter", () => (btn.style.transform = "scale(1.05)"));
    btn.addEventListener("mouseleave", () => (btn.style.transform = "scale(1)"));
    btn.addEventListener("click", onPipelineClick);
    document.body.appendChild(btn);
  }

  function setStatus(text) {
    const btn = document.getElementById("dianji-pipeline-btn");
    if (btn) btn.textContent = text;
  }

  async function onPipelineClick() {
    try {
      setStatus("⏳ 复制 Markdown…");
      const markdown = await triggerCopyAndReadClipboard();
      if (!markdown) {
        setStatus("❌ 未取到 Markdown（点击恢复）");
        setTimeout(() => (setStatus("🚀 发布流水线")), 3000);
        return;
      }

      setStatus("✅ 已复制，启动分发…");
      const title = extractTitleFromMarkdown(markdown) || document.title;
      // 把 markdown 交给 background 去开各平台 tab
      const resp = await chrome.runtime.sendMessage({
        type: "PIPELINE_START",
        markdown,
        title,
        sourceUrl: location.href
      });
      console.log("[dianji] pipeline start resp:", resp);

      // 按钮上直接回显各平台结果（不用翻控制台）
      const summary = (resp?.result || [])
        .map((r) => {
          const err = r.error || r.detail?.error || "";
          return r.ok ? `${r.platform}✅` : `${r.platform}❌${err ? "(" + String(err).slice(0, 28) + ")" : ""}`;
        })
        .join(" ");
      setStatus(summary || "🎉 流水线已启动");
      setTimeout(() => (setStatus("🚀 发布流水线")), 10000);
    } catch (err) {
      console.error("[dianji] pipeline error:", err);
      setStatus("❌ 出错：见控制台");
      setTimeout(() => (setStatus("🚀 发布流水线")), 3000);
    }
  }

  // 模拟点击页面上的「复制 Markdown」按钮，然后从剪贴板读取内容
  async function triggerCopyAndReadClipboard() {
    // ---- 方案 A：如果按钮有稳定选择器，直接点 ----
    let target = COPY_MARKDOWN_SELECTOR
      ? document.querySelector(COPY_MARKDOWN_SELECTOR)
      : null;

    // ---- 方案 B：兜底，按按钮文本模糊查找 ----
    if (!target) {
      const candidates = [...document.querySelectorAll("button, a, [role=button], span, div")];
      target = candidates.find((el) => {
        const t = (el.textContent || "").trim();
        return t.length <= 20 && /复制\s*Markdown|Copy\s*Markdown|复制markdown/i.test(t);
      });
    }

    if (!target) {
      console.error("[dianji] 找不到「复制 Markdown」按钮，请配置 COPY_MARKDOWN_SELECTOR");
      return null;
    }

    // 模拟点击（优先原生 click，必要时补鼠标事件序列）
    simulateClick(target);

    // 等站点把内容写进剪贴板
    await sleep(300);

    // 读取剪贴板（需要 clipboardRead 权限 + 页面处于聚焦状态）
    try {
      const text = await navigator.clipboard.readText();
      return text.trim();
    } catch (err) {
      console.error("[dianji] 读取剪贴板失败:", err);
      return null;
    }
  }

  function simulateClick(el) {
    el.scrollIntoView({ block: "center" });
    const rect = el.getBoundingClientRect();
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2
    };
    el.dispatchEvent(new PointerEvent("pointerdown", opts));
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    el.dispatchEvent(new PointerEvent("pointerup", opts));
    el.dispatchEvent(new MouseEvent("mouseup", opts));
    el.click();
  }

  // ---------- 来自 background 的消息（流水线状态回报 / 重新复制 Markdown） ----------
  function handleMessage(msg, sender, sendResponse) {
    switch (msg.type) {
      case "PIPELINE_STATUS":
        setStatus(msg.text || "");
        sendResponse({ ok: true });
        return false;
      case "COPY_MARKDOWN":
        triggerCopyAndReadClipboard()
          .then((markdown) => sendResponse({ ok: !!markdown, markdown }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }));
        return true; // 异步响应
      default:
        sendResponse({ ok: false });
        return false;
    }
  }

  function extractTitleFromMarkdown(markdown) {
    if (!markdown) return "";
    // 1. YAML frontmatter 中的 title
    const fmMatch = markdown.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
    if (fmMatch) {
      const titleLine = fmMatch[1].match(/^title\s*:\s*(.+)$/m);
      if (titleLine) {
        return titleLine[1].trim().replace(/^["']|["']$/g, "");
      }
    }
    // 2. 正文第一个一级标题 (# 标题)
    const body = fmMatch ? markdown.slice(fmMatch[0].length) : markdown;
    const h1Match = body.match(/^\s*#\s+(.+)$/m);
    if (h1Match) {
      return h1Match[1].trim().replace(/\s+#+\s*$/, "");
    }
    return "";
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }
})();
