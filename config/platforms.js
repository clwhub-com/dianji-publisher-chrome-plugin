// 全局共享配置中心（供 background.js 和 workbench.js 共用，单一数据源）

// WeMD 排版器（富文本平台前置步骤）：填入 markdown -> 点「复制到公众号」-> 得到内联样式 HTML
const WEMD = {
  url: "https://edit.wemd.app/",
  matchUrl: "https://edit.wemd.app/*"
};

// 平台配置：
//   id:               唯一标识
//   name:             显示名
//   url:              发布/新建文章页面入口
//   matchUrl:         判断 tab 加载完成与发文页 URL 校验的匹配串（支持字符串或字符串数组）
//   articleListUrl:   主页文章列表页面（未配置表示暂不支持）
//   supportsMarkdown: true 直接粘贴 Markdown，false 使用 WeMD 内联样式 HTML
//   titleMaxLength:   标题最大长度限制（未设置时不截断）
//   enabled:          是否参与本次流水线
const PLATFORMS = [
  {
    id: "juejin",
    name: "掘金",
    url: "https://juejin.cn/editor/drafts/new",
    matchUrl: "https://juejin.cn/editor/drafts/*",
    articleListUrl: "https://juejin.cn/creator/content/article/essays?status=all",
    articleSelector: {
      url: "div.essays-container > a:nth-child(1)",
      title: "div.essays-container > a:nth-child(1) span.title"
    },
    supportsMarkdown: true,
    enabled: true
  },
  {
    id: "zhihu",
    name: "知乎",
    url: "https://zhuanlan.zhihu.com/write",
    matchUrl: ["https://zhuanlan.zhihu.com/write*", "https://zhuanlan.zhihu.com/p/*/edit*"],
    articleListUrl: "https://www.zhihu.com/creator/manage/creation/article",
    articleSelector: {
      url: 'div[role="list"] > div:nth-child(2) > a:nth-child(1)',
      title: 'div[role="list"] > div:nth-child(2) > a:nth-child(1) span'
    },
    supportsMarkdown: false,
    titleMaxLength: 100,
    enabled: true
  },
  {
    id: "cnblogs",
    name: "博客园",
    url: "https://i.cnblogs.com/posts/edit",
    matchUrl: "https://i.cnblogs.com/posts/edit*",
    articleListUrl: "https://i.cnblogs.com/posts",
    articleSelector: {
      url: "table.table > tbody > tr.post-list-item > td:nth-child(1) a",
      title: "table.table > tbody > tr.post-list-item > td:nth-child(1) a > span > span"
    },
    supportsMarkdown: true,
    enabled: true
  },
  {
    id: "csdn",
    name: "CSDN",
    url: "https://editor.csdn.net/md/",
    matchUrl: "https://editor.csdn.net/md*",
    articleListUrl: "https://mp.csdn.net/mp_blog/manage/article",
    articleSelector: {
      url: "div.article_manage_list div.item-info-oper a:nth-child(4)",
      title: "div.article_manage_list p.article-list-item-txt:nth-child(1)",
      stripQuery: true
    },
    supportsMarkdown: true,
    titleMaxLength: 100,
    enabled: true
  },
  {
    id: "sohu",
    name: "搜狐号",
    url: "https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle",
    matchUrl: "https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle*",
    articleListUrl: "https://mp.sohu.com/mpfe/v4/contentManagement/first/page?newsType=1",
    articleSelector: {
      url: "div.content-list-main > ul > li:nth-child(1) a:nth-child(1)",
      title: "div.content-list-main > ul > li:nth-child(1) a:nth-child(1)"
    },
    supportsMarkdown: false,
    enabled: true
  },
  {
    id: "baijiahao",
    name: "百家号",
    url: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
    matchUrl: "https://baijiahao.baidu.com/builder/rc/edit*",
    articleListUrl: "https://baijiahao.baidu.com/builder/rc/content?type=news",
    articleSelector: {
      url: "div.article-info div.title > a",
      title: "div.article-info div.title > a"
    },
    supportsMarkdown: false,
    titleMaxLength: 64,
    enabled: true
  },
  {
    id: "toutiao",
    name: "头条",
    url: "https://mp.toutiao.com/profile_v4/graphic/publish",
    matchUrl: "https://mp.toutiao.com/profile_v4/graphic/publish*",
    articleListUrl: "https://mp.toutiao.com/profile_v4/graphic/articles",
    articleSelector: {
      url: "div.article-list div.article-card-bone a",
      title: "div.article-list div.article-card-bone a",
      stripQuery: true
    },
    supportsMarkdown: false,
    titleMaxLength: 30,
    enabled: true
  },
  {
    id: "douyin",
    name: "抖音",
    url: "https://creator.douyin.com/creator-micro/content/post/article",
    matchUrl: "https://creator.douyin.com/creator-micro/content/post/article*",
    supportsMarkdown: false,
    titleMaxLength: 30,
    enabled: true
  },
  {
    id: "wechat",
    name: "公众号",
    url: "https://mp.weixin.qq.com/",
    matchUrl: "https://mp.weixin.qq.com/*",
    articleListUrl: "https://mp.weixin.qq.com/",
    articleSelector: {
      url: "div.publish_record_index div.weui-desktop-mass-appmsg__bd_container a",
      title: "div.publish_record_index div.weui-desktop-mass-appmsg__bd_container a > span",
      stripQuery: true
    },
    supportsMarkdown: false,
    titleMaxLength: 64,
    enabled: true
  },
  {
    id: "tencent_cloud",
    name: "腾讯云",
    url: "https://developer.cloud.tencent.com/developer/article/write-new",
    matchUrl: "https://developer.cloud.tencent.com/developer/article/write-new*",
    supportsMarkdown: true,
    titleMaxLength: 64,
    enabled: true
  },
  {
    id: "aliyun",
    name: "阿里云",
    url: "https://developer.aliyun.com/article/new#/",
    matchUrl: "https://developer.aliyun.com/article/new*",
    supportsMarkdown: true,
    titleMaxLength: 64,
    enabled: true
  }
];

// 流水线节奏与超时配置（毫秒）
const TIMING = {
  tabLoadTimeout: 20000,
  wechatLoadTimeout: 60000,
  tabSettleDelay: 1500,
  betweenTabsDelay: 500,
  actionStepDelay: 100
};

// 从 Markdown 提取标题：优先 YAML frontmatter 的 title，其次正文第一个一级标题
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
