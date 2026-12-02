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
//   matchUrl:         判断 tab 加载完成与发文页 URL 校验的匹配串
//   supportsMarkdown: true 直接粘贴 Markdown，false 使用 WeMD 内联样式 HTML
//   enabled:          是否参与本次流水线
const PLATFORMS = [
  {
    id: "juejin",
    name: "掘金",
    url: "https://juejin.cn/editor/drafts/new",
    matchUrl: "https://juejin.cn/editor/drafts/*",
    supportsMarkdown: true,
    enabled: true
  },
  {
    id: "zhihu",
    name: "知乎专栏",
    url: "https://zhuanlan.zhihu.com/write",
    matchUrl: "https://zhuanlan.zhihu.com/write*",
    supportsMarkdown: false,
    enabled: true
  },
  {
    id: "cnblogs",
    name: "博客园",
    url: "https://i.cnblogs.com/posts/edit",
    matchUrl: "https://i.cnblogs.com/posts/edit*",
    supportsMarkdown: true,
    enabled: true
  },
  {
    id: "csdn",
    name: "CSDN",
    url: "https://editor.csdn.net/md/",
    matchUrl: "https://editor.csdn.net/md*",
    supportsMarkdown: true,
    enabled: true
  },
  {
    id: "sohu",
    name: "搜狐号",
    url: "https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle",
    matchUrl: "https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle*",
    supportsMarkdown: false,
    enabled: true
  },
  {
    id: "baijiahao",
    name: "百家号",
    url: "https://baijiahao.baidu.com/builder/rc/edit?type=news",
    matchUrl: "https://baijiahao.baidu.com/builder/rc/edit*",
    supportsMarkdown: false,
    enabled: true
  },
  {
    id: "toutiao",
    name: "头条",
    url: "https://mp.toutiao.com/profile_v4/graphic/publish",
    matchUrl: "https://mp.toutiao.com/profile_v4/graphic/publish*",
    supportsMarkdown: false,
    enabled: true
  },
  {
    id: "douyin",
    name: "抖音",
    url: "https://creator.douyin.com/creator-micro/content/post/article",
    matchUrl: "https://creator.douyin.com/creator-micro/content/post/article*",
    supportsMarkdown: false,
    enabled: true
  },
  {
    id: "wechat",
    name: "微信公众号",
    url: "https://mp.weixin.qq.com/",
    matchUrl: "https://mp.weixin.qq.com/*",
    supportsMarkdown: false,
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
