// popup：展示共享配置中的平台列表 + 连通性测试
const items = [
  { name: "WeMD 排版（富文本前置）", enabled: PLATFORMS.some((p) => p.enabled && !p.supportsMarkdown) },
  ...PLATFORMS
];

const ul = document.getElementById("platforms");
items.forEach((p) => {
  const li = document.createElement("li");
  li.innerHTML = `<span>${p.name}</span><span class="status">${p.enabled ? "✅ 已启用" : "⏸ 未启用"}</span>`;
  ul.appendChild(li);
});

document.getElementById("test").addEventListener("click", async () => {
  const btn = document.getElementById("test");
  const resp = await chrome.runtime.sendMessage({ type: "PIPELINE_TEST" }).catch(() => null);
  btn.textContent = resp?.ok ? "✅ Background 正常" : "❌ Background 异常";
  setTimeout(() => (btn.textContent = "连通性测试"), 2000);
});
