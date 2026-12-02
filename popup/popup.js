// popup：展示平台列表 + 连通性测试（骨架阶段）
const PLATFORMS = [
  { id: "wemd", name: "WeMD 排版（公众号前置）", enabled: true },
  { id: "juejin", name: "掘金", enabled: true },
  { id: "zhihu", name: "知乎专栏", enabled: true },
  { id: "cnblogs", name: "博客园", enabled: true },
  { id: "sohu", name: "搜狐号", enabled: true },
  { id: "baijiahao", name: "百家号", enabled: true },
  { id: "wechat", name: "微信公众号", enabled: true }
];

const ul = document.getElementById("platforms");
PLATFORMS.forEach((p) => {
  const li = document.createElement("li");
  li.innerHTML = `<span>${p.name}</span><span class="status">${p.enabled ? "✅ 已启用" : "⏸ 未启用"}</span>`;
  ul.appendChild(li);
});

document.getElementById("test").addEventListener("click", async () => {
  const btn = document.getElementById("test");
  const resp = await chrome.runtime.sendMessage({ type: "PIPELINE_TEST" }).catch((e) => null);
  btn.textContent = resp?.ok ? "✅ Background 正常" : "❌ Background 异常";
  setTimeout(() => (btn.textContent = "连通性测试"), 2000);
});
