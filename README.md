# 微信文章转 Markdown

把微信公众号文章（`mp.weixin.qq.com`）一键存成 Markdown 文件，图片可以留在线上，也可以下载到本地文件夹。

Chrome / Edge / 360 / QQ 等 Chromium 内核浏览器通用（Manifest V3，最低内核 102），零运行时依赖。

## 功能

- **两种图片处理**：保留在线链接（文件轻）或下载到本地（离线可看，下载失败的图会统计回传，不静默丢图）
- **两种归档方式**：逐篇归档（每篇文章带一个附件文件夹）或平铺归档（所有文章与图片同一层）
- **文件名模板**：`{{title}}`、`{{date:YYYYMMDD}}`、`{{time:HHmmss}}` 等占位符，落盘前实时预览
- **图片引用三种写法**：相对当前笔记 `./`、相对库根、自定义前缀（适配 Obsidian 等）
- **三个入口**：页面上常驻浮窗（可拖动 / 固定）、扩展弹窗、批量链接队列
- **批量导出**：贴入多条链接排队导出，关闭页面后队列仍在后台继续，可暂停 / 清空
- **导出记录**：按标题、作者检索历史导出，点标题跳原文，一键清空

## 安装

### 从源码加载（开发 / 自用）

```bash
npm run build          # 生成 dist/chromium 与 dist/wxmd-<version>-chromium.zip
```

打开 `chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」→ 选择 `dist/chromium`。

### 商店上传

`npm run build` 产出的 zip 可直接提交到 Chrome Web Store / Edge Add-ons / Opera Add-ons。

本地要出 `.crx`（双击安装用）则执行 `npm run pack`，同时会生成 `.pem` 签名私钥——**私钥丢了就无法用同一扩展 ID 发版，务必备份**。

## 开发

项目没有 `node_modules`：`package.json` 只用于脚本入口，不需要 `npm install`。

```bash
npm run check    # 所有 js 过一遍 node --check（语法校验）
npm run build    # 出扩展目录 + 商店 zip
npm run pack     # 出 crx（需要本机有 Chrome / Edge）
```

### 目录

| 路径 | 作用 |
| --- | --- |
| `manifest.json` | MV3 清单：权限、后台、内容脚本 |
| `background.js` | 后台服务：导出调度、图片下载、队列泵、更新检查、导出记录 |
| `content.js` | 正文提取：把文章 DOM 转成 Markdown（唯一注入页面的提取脚本） |
| `floating.js` | 页面浮窗（`closed` shadow DOM，页面脚本无法反查） |
| `popup.html` / `popup.js` | 工具栏弹窗：当前文章、导出按钮、入口链接 |
| `options.html` / `options.js` | 详细配置：命名模板、归档方式、图片处理、预览 |
| `queue.html` / `queue.js` | 批量链接导出队列 |
| `history.html` / `history.js` | 导出记录页（检索 / 跳原文 / 清空） |
| `lib/naming.js` | 命名与路径内核：模板解析、非法字符净化、图片引用生成（配置页预览与后台落盘共用同一份） |
| `lib/turndown.js` + `lib/turndown-plugin-gfm.js` | HTML → Markdown 转换内核（含表格、删除线、任务列表扩展） |
| `lib/codeblock.js` | 代码块：语言识别、行号残渣清理、围栏长度自适应 |
| `lib/compat.js` | 微信编辑器产物兼容：标题层级、强调嵌套、装饰性 fieldset |
| `lib/blocks.js` / `lib/tables.js` | 引用块、表格的归一处理 |
| `lib/attachment.js` / `lib/imagepost.js` | 附件卡片、图片卡片的内联处理 |
| `lib/download.js` | 下载落盘与文件名冲突处理 |
| `lib/queue.js` / `lib/update.js` / `lib/history.js` | 队列状态机、版本检查、导出记录（后台与页面共用） |
| `lib/injectlist.js` | 注入清单（后台 `executeScript` 与弹窗共用一份，加模块只改这里） |
| `lib/theme.css` | 品牌色变量：四个页面与浮窗共用的唯一来源 |
| `tools/check.js` | 遍历全仓 js 做 `node --check` 语法校验 |
| `tools/build.js` / `tools/fileset.js` | 生成 zip；打包清单 |
| `tools/pack.js` | 生成 crx |
| `version.json` | 更新检查用的版本声明（**不打包**，需与服务端 / 仓库根目录那份一致） |

`icons/icon1024.png` 是商店列表与宣发用的原图，只留在仓库里，不进入安装包（见 `tools/fileset.js` 的 `EXCLUDE`）。

## 权限与隐私

### 权限逐条说明

| 权限 | 用途 | 不做的事 |
| --- | --- | --- |
| `activeTab` | 点弹窗或浮窗时才临时取得当前标签页的脚本注入许可 | 不在后台常驻读取标签页内容 |
| `scripting` | 向文章页注入正文提取脚本（`content.js` 与 `lib/` 下的模块） | 不向非 `mp.weixin.qq.com` 页面注入 |
| `downloads` | 把 Markdown 与图片写入下载目录 | 不上传到任何服务器 |
| `storage` | 保存配置、导出队列、导出记录（全部在 `storage.local`） | 不使用 `storage.sync`，数据不出本机 |
| `tabs` | 判断这篇文章是否已经开着，开着就切过去，不再多开一个标签页 | 不读取浏览历史、不枚举标签页列表 |
| `alarms` | 批量队列的后台推进、更新检查的节流 | 不做定时上报 |

主机权限只有 `https://mp.weixin.qq.com/*`；更新检查走 CORS，没有为它另开主机权限。

### 隐私

- 文章内容与图片只在本地处理，不上传任何服务器
- 导出记录在本机保存**标题、作者、原文链接、导出时间、相对下载目录的文件路径**（如 `20261211_标题/标题.md`，不含用户名与盘符）五个字段，上限 500 条，记录页可一键清空；这几个字段只用于检索与回看，不参与任何网络请求
- 「新版本提醒」默认关闭；关闭状态下一次网络请求都不发，打开后每 24 小时只读取 `version.json` 的版本号与更新说明
- 图片下载默认只允许微信图床域名，其余保留在线链接；这是为了挡住「域名解析到内网」的 SSRF（见 `lib/defaults.js` 的 `allowExternalImages`）
- 更新信息里的下载地址只接受 `http(s)`，非此协议的链接不会出现在「前往下载」上

## 已知限制

- 只支持 `mp.weixin.qq.com` 的文章页，其它站点不注入脚本
- 微信编辑器产出的部分排版（自定义卡片、视频、音频）无法完整还原，会退化成链接或原文片段
- 更新检查读取仓库 `main` 分支的 `version.json`，仓库为私有或改名后该功能失效
- 图片引用方式只认 `relative` / `note` / `custom` 三种取值；从 1.16.x 及更早版本升级上来时，旧配置里的 `parent` / `vault` 会回落到默认的 `note`，需要在配置页重新选一次
