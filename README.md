# wileyz

一个用 Astro 5 构建的个人主页，包含首页、博客、作品集、关于我、RSS 和 404 页面。暖纸色与墨色两套主题，纯 SVG 几何版画，正文优先。没有前端框架，也不需要数据库。

仓库附有 **3 篇示例文章和 3 个示例作品**。页面已标注示例；上线前请替换个人介绍、项目经历和联系方式。空的社交地址显示「待填」，不会跳向虚构账号。

## 使用可视化管理后台（`/admin/`）

直接打开 `/admin/`，即可编辑博客、作品和个人资料。公开导航不放后台入口；后台不进入站点地图，并设置 `noindex, nofollow`。编辑器和预览脚本只在后台加载。

- **本地免 Token**：运行 `npm run dev`，打开 `http://localhost:4321/admin/`。后台自动进入「本地直写模式」，保存直接修改当前仓库文件；不会提交或推送。`npm run preview` 只预览静态产物，不提供本地读写。
- **线上 GitHub 发布**：打开 `https://zwiley.github.io/admin/`，默认连接 `ZWiley/ZWiley.github.io` 的 `master` 分支。按页面的三步提示创建 fine-grained Token，只授权目标仓库的 `Contents: Read and write`，然后点击「验证并进入后台」。
- **保存与上线**：线上保存会创建 GitHub 提交，现有 Actions 通常约 45 秒完成部署，以「部署进度」为准。当前工作流只监听 `main` 和 `master`；连接其他分支时，提交会成功但不会自动部署。勾选「存为草稿」的博客不会公开。
- **Token 与冲突**：Token 只保存在当前浏览器的 `localStorage`，请求直连 `api.github.com`，不经过第三方。请勿在共用电脑保存；「断开连接」会清除它。远端文件被别人修改时，后台显示最新原文并保留你的编辑，核对后才能明确重试，不会悄悄覆盖。

权限验证先检查账号的仓库写权限、指定分支及配置文件，再用全零 SHA 发起一次必然不匹配的更新请求。GitHub 返回 `409` 才通过，文件不变，也不创建提交；分支保护、Token 失效或部署失败仍会在实际保存或 Actions 中明确报错。仓库必须已包含本项目的内容目录和站点配置。

文章文件名只允许小写字母、数字和短横线，首字符不能是短横线。已有文章和作品的文件名只读，避免改坏公开链接。标签、技术栈用逗号分隔；值里本身有逗号时，用英文双引号包住。Markdown 预览支持常用标题、列表、引用、代码与链接，不执行原始 HTML。Frontmatter 按本项目字段处理，编辑后保留字段值及正文；格式化会统一引号，不保留 YAML 注释和排版。

本地接口只在开发服务器挂载，只接受本机回环访问和同源请求；写入仅接受 JSON，并限制在 `src/content/blog/*.md`、`src/content/projects/*.md` 和 `src/content/site.json`。站点配置不能通过删除接口删除。后台页面本身是公开静态文件，`noindex` 不是登录权限；真正的线上写权限由 GitHub Token 决定。同源脚本能读取 localStorage 中的 Token，因此不要在主站发布来源不明的 HTML 或脚本，并为 Token 设置有效期。

仓库也附有 `.pages.yml`，以后使用 Pages CMS OAuth 时可直接识别三个内容区。新建文件时仍请使用上述英文文件名规则。后台不依赖 Pages CMS，也无需运行常驻服务。

### 后台校验

不需要安装测试工具，以下脚本复用仓库已有的构建工具：

```bash
npm run build
node node_modules/typescript/bin/tsc --noEmit
node scripts/admin-markdown.test.mjs
node scripts/admin-integration.test.mjs
ADMIN_LIVE_TEST=1 node scripts/admin-integration.test.mjs
```

集成脚本默认在临时目录调用真实本地中间件，验证读写、路径限制、同源边界，并模拟 GitHub 的权限错误和 SHA 冲突；不会连接真实 GitHub。最后一条额外启动 `astro dev`，测试真实 HTTP 接口后清理临时文件和进程，需要环境允许监听本地端口。

运行 `node scripts/admin-browser-fixture.mjs` 后，用浏览器打开输出的临时 HTML，可运行界面操作及 375 / 768 / 1440px 布局校验。该页面模拟所有网络请求，不会写入仓库或创建提交。浏览器完成后标题显示 `PASS` 或具体错误。需要对照公开页产物时，给集成脚本设置 `WILEYZ_BASELINE_DIR`，指向修改前的 `dist` 副本，即可逐字节比较。

## 本地使用

依赖已就绪，无需额外安装 npm 包。使用可正常运行的 Node.js 22.12+ 或 24 LTS。

```bash
npm run dev       # 本地开发，默认 http://localhost:4321
npm run build     # 静态构建，输出到 dist/
npm run preview   # 预览刚才的构建产物
```

`preview` 不会自动重新构建，修改文件后先运行 `build`。拉丁标题和等宽字使用 `public/fonts/` 中的本地 WOFF2，中文与正文直接使用系统字体；页面不请求外部字体服务。本地字体采用 `font-display: swap`，下载期间先显示系统字体。

构建会把 CSS 内联到 HTML，省去独立样式表请求。站内链接进入视口后由 Astro 自动预取；旧知识库与社交外链不由新站预取。文章页顶部的细线显示当前阅读进度，减少动态效果的系统设置同样生效。

### 当前沙盒的 Node 环境

验收时发现本机默认的 Node 22 缺少 `libsimdjson.36.dylib`，这是运行环境问题。系统中 `/opt/homebrew/bin/node` 可用；受限沙盒还需要关闭 Astro 遥测，避免写入工作区外的偏好目录。可这样执行：

```bash
PATH="/opt/homebrew/bin:$PATH" ASTRO_TELEMETRY_DISABLED=1 npm run build
```

`dev` 和 `preview` 也可使用相同前缀。普通开发环境直接使用前面的三条命令即可，无需改项目脚本。

## 文件放在哪里

```text
.github/workflows/deploy.yml    GitHub Pages 自动构建与部署
public/fonts/                   同源拉丁标题与等宽 WOFF2 字体
public/favicon.svg              站点图标
src/
  config/site.ts                合并内容数据与固定导航，保持原 site 导出
  content/site.json             个人资料、社交链接、关于我文案
  content.config.ts             内容字段定义与校验
  content/blog/*.md             博客文章
  content/projects/*.md         作品介绍
  components/                   页头、页脚、目录、文章条目与 SVG 版画
  layouts/BaseLayout.astro      公共布局、SEO 与主题初始化
  pages/                        首页、列表、详情、RSS、404
  pages/admin/index.astro       独立内容后台，不进入公开导航
  scripts/admin.ts              原生 DOM 编辑与发布交互
  styles/admin.css              后台样式，复用 tokens.css
  styles/tokens.css             两套主题颜色、字体与公共尺寸
  styles/global.css             基础排版与公共样式
  styles/prose.css              Markdown 正文、代码与表格
  utils/                        内容排序、日期与阅读时间
astro.config.mjs                域名、站点地图、代码高亮
```

## 改成你的主页

在 `/admin/` 的「站点与关于我」中编辑，或直接修改 `src/content/site.json`；固定导航仍在 `src/config/site.ts`：

- `name`、`author`、`subtitle`、`description`：站名、作者、刊头与 SEO 描述。
- `email`：只填邮箱地址，例如 `hello@example.com`，不要加 `mailto:`。
- `github`：已设为 `https://github.com/zwiley`；`x` 仍留空，显示待填状态。
- `knowledgeBase`：独立旧站入口，`label` 为「随记」，`title` 为「ZWiley 的随记」，`href` 为 `https://zwiley.github.io/mybook/`。
- `knowledgeBase.description`：原样保留的旧站技术知识库（MkDocs），收纳 C++、计算机基础、Muduo 源码、数据库与 Go 读书笔记。首页、博客、作品集、关于我四项导航及示例内容保留。
- `intro`：首页标题与自述；`about`：完整介绍、关注领域、时间线和工具。
- 真实介绍完成后，把 `about.isSample` 改为 `false`，移除示例提示。

域名在 `astro.config.mjs` 的 `site` 中统一配置，默认是 `https://zwiley.github.io`（不带末尾斜杠）。本项目部署到 GitHub Pages 根站，不设置 `base`，也不加 `/mybook/`。以后更换域名时，替换 `site` 并重新构建；Canonical、Open Graph、RSS 和 sitemap 都会跟随更新。字标与签名跟随站名，版画中的 `W · Z`、首页刊年和 favicon 则在对应组件中修改。

所有手写颜色集中在 `src/styles/tokens.css`，其他样式通过变量引用。代码块的语法颜色由 Shiki 的 GitHub 亮暗主题生成，底色仍使用纸张令牌。标题和正文是两组字体，代码与数字使用等宽字体。

## 写一篇博客

在 `src/content/blog/` 新建 `my-first-note.md`。文件名就是地址，例如 `/blog/my-first-note/`，尽量使用小写英文与短横线。文章发布后不要随意改文件名，以免旧链接失效。

可复制这个模板：

```markdown
---
title: '我的第一篇笔记'
description: '用一两句话说清这篇文章讨论什么。'
pubDate: 2026-12-13
# updatedDate: 2026-12-14
tags: ['工程', '写作']
featured: true
draft: false
isSample: false
---

从一个具体的问题开始。

## 问题是什么

写下背景与约束。

### 一次尝试

写下做法，以及你实际观察到的结果。

## 留下的判断

记录值得下次复用的经验。
```

- 正文从 `##` 开始，文章标题由页面渲染；`##`、`###` 自动进入目录。
- `featured: true` 可进入首页，首页按发布日期取最近的 3 篇精选。
- `draft: true` 不生成详情页，也不会出现在首页、归档、前后篇导航和 RSS 中。
- `isSample: true` 会显示示例徽标与编辑便签；自己的文章设为 `false`。
- `updatedDate` 可省略，填写后显示修订日期；日期统一按 UTC 展示，避免时区改变发布日期。
- 标签来自所有非草稿文章，筛选结果可通过 `?tag=工程` 分享；浏览器前进、后退会同步筛选。
- 支持 Markdown 标题、引用、列表、表格与带语言名的代码围栏。代码块有复制按钮，宽表格和代码只在自身区域滚动。

阅读统计按正文中的汉字与英文/数字词组计数：汉字约 350 字/分钟，英文约 200 词/分钟，二者耗时相加、向上取整，最低 1 分钟。统计保留代码内容，忽略 Markdown 图片和链接地址，因此是阅读估算，不是排版字符总量。

替换示例时，直接删除或编辑三个原有 `.md` 文件即可。文章归档、标签和 RSS 会在下次构建时更新。

## 添加一个作品

在 `src/content/projects/` 新建 `my-project.md`，地址为 `/portfolio/my-project/`：

```markdown
---
title: '项目名称'
subtitle: '一句话定位'
summary: '描述它解决的具体问题。'
year: '2026'
status: '维护中'
role: '设计与开发'
stack: ['TypeScript', 'Astro', 'CSS']
highlights:
  - '值得说明的设计选择'
  - '读者可以实际检查的功能'
# demoUrl: 'https://example.com'
# repoUrl: 'https://github.com/your-name/your-project'
featured: true
order: 4
coverPattern: grid
isSample: false
---

## 为什么做

描述问题与使用场景。

## 如何实现

写下关键选择、约束和取舍。

## 回头再看

哪些部分符合预期，哪些地方还想调整？
```

- `year` 必须带引号，作为字符串保存。
- `order` 越小越靠前；首页显示排序最靠前的 3 个 `featured` 项目。
- `coverPattern` 可选 `grid`（网格）、`waves`（波形）或 `layers`（叠纸）。
- `demoUrl`、`repoUrl` 可省略或留空。填写完整地址后，详情页会自动显示可点击按钮。
- `isSample` 控制示例说明，不影响排序或发布。

## 推送到 GitHub

以下步骤供你确认内容后手动执行，本次交付不会推送或发布。

1. 在 GitHub 创建空仓库，不自动生成 README。
2. 在本地确认 `git status`，确保没有把密钥、`node_modules/` 或 `dist/` 放进暂存区。
3. 首次提交并关联仓库。将地址替换成自己的仓库：

```bash
git add .
git commit -m "Build wileyz personal site"
git branch -M main
git remote add origin https://github.com/YOUR_NAME/YOUR_REPOSITORY.git
git push -u origin main
```

如果已有 `origin`，先用 `git remote -v` 检查，不要重复添加或覆盖已有地址。

## 部署上线

### 默认：GitHub Pages 根站（与 `/mybook/` 知识库共存）

本项目已选择部署到 `https://zwiley.github.io/`，对应仓库为 `zwiley/zwiley.github.io`。仓库内置 `.github/workflows/deploy.yml`，工作流配置以该文件为准，无需另外复制 YAML。

1. 在 `zwiley` 账号下准备公开仓库 `zwiley.github.io`；新建时不自动生成 README。上节推送命令中的远端地址使用 `https://github.com/zwiley/zwiley.github.io.git`。
2. 在仓库 **Settings → Pages → Source** 中选择 **GitHub Actions**。
3. 确认内容后，将项目、工作流和 `package-lock.json` 一起手动提交并推送到 `main` 或 `master`。后续推送到这两个分支会自动构建并部署，也可在 **Actions** 中手动触发（`workflow_dispatch`）。本次交付不提交、不推送，也不执行部署。
4. 推送后到 **Actions** 查看运行结果；部署成功后再打开根站，检查页面、RSS 和站点地图。

内置工作流分为构建和部署两个任务：

- 构建在 `ubuntu-latest` 上运行：`actions/checkout@v4` 拉取代码，`actions/setup-node@v4` 配置 Node.js 22 和 npm 缓存，依次执行 `npm ci`、`npm run build`。构建时设置 `ASTRO_TELEMETRY_DISABLED: '1'`，再用 `actions/upload-pages-artifact@v3` 上传 `./dist`。
- 部署等待构建成功后，在 `ubuntu-latest` 上用 `actions/deploy-pages@v4` 发布到 `github-pages` 环境；环境地址取自 `steps.deployment.outputs.page_url`。
- 权限为 `contents: read`、`pages: write`、`id-token: write`；并发组为 `pages`，`cancel-in-progress: false`，不取消正在进行的部署。

旧知识库继续由独立仓库 `zwiley/mybook` 使用 MkDocs 发布到 `https://zwiley.github.io/mybook/`。新站只通过「随记」链接过去，不迁移内容，不改旧仓库，也不合并两站的构建或部署。

官方说明：[Astro 的 GitHub Pages 部署指南](https://docs.astro.build/en/guides/deploy/github/) · [GitHub Pages 自定义工作流](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages) · [用户站与项目站地址](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)。

### 备选：Cloudflare Pages（Astro 预设自动构建）

可通过 Cloudflare Pages 免费计划接入 GitHub，让它在收到新提交后自动构建。选择 Astro 预设会自动填入构建命令和输出目录，无需手写构建工作流；首次仍需授权仓库并确认以下设置。

1. 在 Cloudflare 控制台打开 **Workers & Pages**，选择 **Create application**，点击页面底部的 **Get started / Continue to Pages**，再选择 **Import an existing Git repository**。
2. 授权并选择刚才的 GitHub 仓库，选择 Astro 预设并核对：

| 选项 | 填写内容 |
| --- | --- |
| 生产分支 | `main`，或你的实际主分支 |
| Framework preset | `Astro` |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Root directory | 仓库根目录，留空 |

3. 保存并部署。Cloudflare 会自行安装仓库声明的依赖并运行构建，不需要给这个静态站添加 Cloudflare adapter。
4. 打开分配的 `*.pages.dev` 地址，检查文章、作品、RSS 与 404；将实际域名写回 `astro.config.mjs` 后再次提交。
5. 若有自己的域名，可在 Pages 项目的自定义域名设置中绑定。

官方说明：[Git integration](https://developers.cloudflare.com/pages/get-started/git-integration/) · [Build configuration](https://developers.cloudflare.com/pages/configuration/build-configuration/)。这里使用 **Pages 的 Git 集成**，不创建 Worker。

## 上线前检查

- 替换示例文章、作品、个人介绍与社交地址。
- 更新站点域名，运行 `npm run build`，用 `npm run preview` 检查产物。
- 检查亮暗主题、手机导航、标签筛选、目录跳转和代码复制。
- 确认 `dist/` 含首页、博客与作品详情、`about/index.html`、`rss.xml`、`404.html`、`sitemap-index.xml`。

主题偏好保存在浏览器的 `wileyz-theme` 键中。尚未选择时跟随系统；不允许本地存储时，按钮仍可切换当前页面主题。没有 JavaScript 时，内容与页面导航仍可阅读，主题切换、筛选和复制增强不启用。
