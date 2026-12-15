![抵岸纪 GEO内容发布助手](./icons/icon128.png)

# 抵岸纪 GEO内容发布助手

[![抵岸纪官网][badge-site]](https://growth.clwhub.com)
![Chrome Manifest V3][badge-mv3]
![Version][badge-ver]
[![License: MIT][badge-license]](./LICENSE)

[badge-site]: https://img.shields.io/badge/%E6%8A%B5%E5%B2%B8%E7%BA%AA-GEO_AI%E6%90%9C%E7%B4%A2%E4%BC%98%E5%8C%96-blue?style=flat-square
[badge-mv3]: https://img.shields.io/badge/Chrome-Manifest_V3-4285F4?style=flat-square&logo=googlechrome&logoColor=white
[badge-ver]: https://img.shields.io/badge/Version-0.1.2-green?style=flat-square
[badge-license]: https://img.shields.io/badge/License-MIT-yellow?style=flat-square

基于 Chrome Manifest V3 Side Panel 的多平台文章分发与最新文章链接提取工具，已正式上架 [Chrome Web Store](https://chromewebstore.google.com/detail/%E6%8A%B5%E5%B2%B8%E7%BA%AA-geo%E5%86%85%E5%AE%B9%E5%8F%91%E5%B8%83%E5%8A%A9%E6%89%8B/gmkmilelkcdkilfmjdolbknlclffjmgm)，可前往 [插件主页](https://growth.clwhub.com/geo-tools/publisher) 了解详情，由 [抵岸纪](https://growth.clwhub.com) 开源维护。

帮助品牌与内容团队将 Markdown 内容一键分发至 11 大主流内容平台并批量提取文章链接，搭配 [抵岸纪免费 GEO 工具](https://growth.clwhub.com/geo-tools)（GEO 排名查询、AI 搜索提示词研究、AI 搜索拆解），打通从 AI 搜索诊断到多平台信源布局的完整链路。

## 支持平台

| 平台 | 正文格式 | 标题长度上限 | 提取最新文章链接 |
| --- | --- | --- | --- |
| 掘金 | Markdown 原文 | 不限 | 支持 |
| 知乎 | WeMD 内联样式 HTML | 100 字 | 支持 |
| 博客园 | Markdown 原文 | 不限 | 支持 |
| CSDN | Markdown 原文 | 100 字 | 支持 |
| 搜狐号 | WeMD 内联样式 HTML | 不限 | 支持 |
| 百家号 | WeMD 内联样式 HTML | 64 字 | 支持 |
| 头条 | WeMD 内联样式 HTML | 30 字 | 支持 |
| 抖音 | WeMD 内联样式 HTML | 30 字 | 暂不支持 |
| 公众号 | WeMD 内联样式 HTML | 64 字 | 支持 |
| 腾讯云开发者社区 | Markdown 原文 | 64 字 | 暂不支持 |
| 阿里云开发者社区 | Markdown 原文 | 64 字 | 暂不支持 |

## 核心功能

- **独立侧边栏工作台**：点击扩展图标打开 Chrome Side Panel，支持直接粘贴 Markdown 或导入本地 `.md` / `.markdown` / `.txt` 文件，自动提取 YAML frontmatter `title` 或首个一级标题，并自动保存草稿（300ms 防抖）。
- **WeMD 富文本预处理**：勾选了知乎、搜狐号、百家号、头条、抖音或公众号等富文本平台时，自动通过 `https://edit.wemd.app/` 生成内联样式 HTML。
- **巡检发文页**：一键检查所选平台的发文页能否正常打开并校验登录状态，异常时停留在对应标签页并弹出提示。
- **一键多平台填入**：先巡检打开所有目标发文页，再逐个激活标签页填入标题与正文；各平台编辑器互不干扰。
- **获取最新文章链接**：依次激活所选平台的文章列表页，提取最新一条文章的 URL 与标题，高亮并滚动定位目标链接后，按 `url 空格 title` 格式批量写入剪贴板。

## 安装与使用

### 方式一：Chrome 应用商店安装（推荐）

直接前往 [Chrome Web Store - 抵岸纪 GEO内容发布助手](https://chromewebstore.google.com/detail/%E6%8A%B5%E5%B2%B8%E7%BA%AA-geo%E5%86%85%E5%AE%B9%E5%8F%91%E5%B8%83%E5%8A%A9%E6%89%8B/gmkmilelkcdkilfmjdolbknlclffjmgm) 点击 **添加至 Chrome** 即可完成安装。

### 方式二：本地源码加载（开发者模式）

1. 克隆或下载本仓库到本地。
2. 打开 Chrome 浏览器，访问 `chrome://extensions/` 并开启右上角 **开发者模式**。
3. 点击 **加载已解压的扩展程序**，选择本仓库根目录。

### 使用步骤

1. 使用前请先在浏览器中登录需要发布的各内容平台账号（若使用富文本平台，需确保 `edit.wemd.app` 可正常访问并允许剪贴板读写权限）。
2. 点击浏览器工具栏的「抵岸纪 GEO内容发布助手」图标打开侧边栏，输入或导入 Markdown、勾选目标平台后，即可使用 **巡检发文页**、**发文** 或 **获取最新文章链接**。
3. **安全边界**：本插件仅负责自动填入标题与正文，**不会替你点击各平台的最终“发布 / 群发”按钮**，封面、标签、分类及最终发布均由你手动确认。

## 目录结构

```text
.
├── manifest.json            # 扩展清单（MV3 权限、Side Panel、内容脚本配置）
├── background.js            # 后台 Service Worker（流水线调度、巡检、文章链接提取）
├── config/
│   └── platforms.js         # 平台配置、超时参数与 Markdown 标题提取工具
├── content/
│   └── platform.js          # 各平台编辑器适配器与页面状态提示条
├── workbench/
│   ├── workbench.html       # 侧边栏工作台页面与样式
│   └── workbench.js         # 工作台交互、草稿持久化与进度展示
└── icons/                   # 扩展图标（16 / 32 / 48 / 128）
```

## 关于抵岸纪

<a href="https://growth.clwhub.com"><img src="./brand-logo.png" width="64" alt="抵岸纪" /></a>

[抵岸纪](https://growth.clwhub.com) 专注于 AI 搜索优化（GEO）服务与企业知识库建设，围绕真实产品、案例与公司信息打造可核对、口径一致的内容体系，让品牌在豆包、DeepSeek 等主流 AI 平台中被准确理解与推荐。

- **插件主页**：[https://growth.clwhub.com/geo-tools/publisher](https://growth.clwhub.com/geo-tools/publisher)
- **官网主页**：[https://growth.clwhub.com](https://growth.clwhub.com)
- **免费 GEO 工具**：[GEO 排名查询 / AI 搜索提示词研究 / AI 搜索拆解](https://growth.clwhub.com/geo-tools)
