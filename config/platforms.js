// WeMD 排版器（公众号前置步骤）：pipeline 会先打开它，填 markdown 后点「复制到公众号」，
// 得到带样式富文本 HTML 后再进公众号编辑器
const WEMD = {
  url: "https://edit.wemd.app/",
  matchUrl: "https://edit.wemd.app/*"
};

// 平台配置中心
// 每个平台需要配置：
//   id:        唯一标识
//   name:      显示名
//   url:       发布/新建文章页面入口
//   matchUrl:  background 判断该 tab 加载完成的匹配串（传给 chrome.tabs）
//   editorSelector: 编辑器选择器（content/platform.js 粘贴时定位用），TODO 按实际页面调试后填
//   enabled:   是否参与本次流水线
const PLATFORMS = [
  {
    id: "juejin",
    name: "掘金",
    url: "https://juejin.cn/editor/drafts/new",
    matchUrl: "https://juejin.cn/editor/drafts/*",
    editorSelector: ".CodeMirror, [contenteditable=true], textarea", // TODO: 调试确认
    supportsMarkdown: true,
    enabled: true
  },
  {
    id: "zhihu",
    name: "知乎专栏",
    url: "https://zhuanlan.zhihu.com/write",
    matchUrl: "https://zhuanlan.zhihu.com/write*",
    editorSelector: ".public-DraftEditor-content, [contenteditable=true]", // TODO: 调试确认
    supportsMarkdown: false,
    enabled: true
  },
  {
    id: "cnblogs",
    name: "博客园",
    url: "https://i.cnblogs.com/posts/edit",
    matchUrl: "https://i.cnblogs.com/posts/edit*",
    editorSelector: "textarea, .CodeMirror, [contenteditable=true]", // TODO: 调试确认
    supportsMarkdown: true,
    enabled: true
  },
  {
    id: "sohu",
    name: "搜狐号",
    url: "https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle",
    matchUrl: "https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle*",
    editorSelector: ".ProseMirror, .ql-editor, [contenteditable=true], iframe#ueditor_0", // TODO: 调试确认
    supportsMarkdown: false,
    enabled: true
  },
  {
    id: "baijiahao",
    name: "百家号",
    url: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
    matchUrl: "https://baijiahao.baidu.com/builder/rc/edit*",
    editorSelector: "iframe#ueditor_0, .ProseMirror, [contenteditable=true]", // TODO: 调试确认
    supportsMarkdown: false,
    enabled: true
  },
  {
    id: "wechat",
    name: "微信公众号",
    url: "https://mp.weixin.qq.com/",
    matchUrl: "https://mp.weixin.qq.com/*",
    // 两段式：先开首页取 token 跳编辑页（编辑页 URL 无法预知），正文在 UEditor iframe 里
    editorSelector: "iframe#ueditor_0", // TODO: 调试确认（新编辑器可能不同）
    supportsMarkdown: false,
    enabled: true
  }
];

// 博客页上「复制 Markdown」按钮的选择器，TODO 按实际 DOM 调整
const COPY_MARKDOWN_SELECTOR = ""; // 例如: "#copy-markdown-btn" 或含文本匹配见 blog.js

// 流水线节奏（毫秒）
const TIMING = {
  tabLoadTimeout: 20000,   // 等待平台页加载的超时
  tabSettleDelay: 1500,    // 加载后再额外等待渲染的时间
  betweenTabsDelay: 500    // 两个平台之间的间隔
};
