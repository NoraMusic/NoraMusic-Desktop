# NoraMusic Desktop

NoraMusic 桌面端音乐播放器，基于 **Electron + React 19 + TypeScript + Vite** 构建，面向 **macOS (Apple Silicon)** 与 **Windows (x64)**。

桌面端坚持**「轻量应用壳层 + 开放插件画布」**架构：桌面端只负责窗口形态、本地音乐库、安全音频引擎、云同步、一起听与插件宿主能力；各在线曲库的主页排版、榜单、歌单与交互体验均由插件以独立 Web UI 自由实现。

---

## 目录

- [功能特性](#功能特性)
- [架构概览](#架构概览)
- [插件主页与宿主桥接](#插件主页与宿主桥接)
- [仓库结构](#仓库结构)
- [本地开发](#本地开发)
- [测试与验收](#测试与验收)
- [打包与发布](#打包与发布)
- [相关文档与生态](#相关文档与生态)
- [致谢与参考](#致谢与参考)

---

## 功能特性

- **多窗口形态与现代质感**：
  - 磨砂质感主窗口（侧边栏 + 悬浮顶栏 + 底部居中播放岛）与自定义全局壁纸支持。
  - 沉浸式全屏播放页（`FullPlay`）、可调整大小的多模式迷你播放器（`MiniWindow`）及支持交互控制的独立悬浮桌面歌词（`DesktopLyric`）。
  - 系统托盘、全局快捷键与媒体键支持。
- **本地音乐库与安全播放引擎**：
  - 扫描并导入本地音频文件，使用 `music-metadata` 解析曲目标签与封面。
  - 独立可信音频页持有单一 `HTMLAudioElement` 与音效/均衡器管线，通过受控 `nora-media` 自定义协议与 `MediaBroker` 代理本地与远程流媒体播放。
  - 智能音频缓存、下载队列管理（含标签写入）、DLNA 投屏及外部歌单导入。
- **收藏、歌单与队列管理**：
  - 「我喜欢的音乐」（最新优先排序）、自建歌单（支持封面设置、拖拽排序与多选批量操作）、最近播放与共享播放队列抽屉。
- **双类型插件体系与沙箱隔离**：
  - 支持 **曲库插件（`catalog`）** 与 **音乐源插件（`source`）**，支持多音源优先级调度、洛雪（LX）自定义脚本导入与澜音 `ceru-v3` 协议。
  - 插件代码运行在独立子进程与 QuickJS/WASM 沙箱中，所有出站请求受 `NetworkBroker` 域名白名单与权限策略约束。
  - 内置 ShipHub 插件商店集成与桌面端应用自动更新检查。
- **云端同步、一起听与 AI 助手**：
  - 对接 [NoraMusic](https://github.com/mynora-dot/NoraMusic) 云服务，实现账号登录、收藏/歌单/最近播放云同步以及基于 WebSocket 的「一起听」实时房间。
  - 内置桌面端 AI 服务模块，辅助找歌与控播交互。

---

## 架构概览

```mermaid
flowchart LR
  UI["React 渲染进程\n主窗 / 迷你窗 / 桌面歌词"] <-->|"Preload 限权 IPC"| Main["Electron 主进程\nDesktopHost · Node.js"]
  UI -.->|"沙箱 iframe + window.nora"| PluginUI["插件自定义主页\nui/index.html"]
  Main <-->|"播放控制与媒体事件"| Audio["独立可信音频页\n单一 HTMLAudioElement + EQ"]
  Audio -->|"nora-media 流式代理"| Media["MediaBroker"]
  Main --> DB["SQLite 资料库\nnode:sqlite Worker"]
  Main --> Net["受控 NetworkBroker"]
  Main --> Host["PluginService & Runner"]
  Host <-->|"版本化 IPC"| QJS["独立插件运行进程\nQuickJS / WASM"]
  Host --> Net
  Media --> Net
  Media --> Local["本地音频与缓存文件"]
```

关键工程决策：
- **零原生编译数据库**：直接使用 Electron 内置的 `node:sqlite`，配合后台 Worker 承载持久化查询与迁移。
- **严格窗口隔离**：所有窗口开启 `sandbox`、`contextIsolation` 与 `webSecurity`，主进程对每条 IPC 校验窗口角色与参数契约。
- **多产物构建**：Vite 负责渲染进程构建，[`scripts/build-desktop.mjs`](scripts/build-desktop.mjs) 使用 `esbuild` 打包主进程、preload、独立音频页、SQLite Worker 与插件运行器。

---

## 插件主页与宿主桥接

桌面端对所有曲库插件主页实行**单一自定义 UI 标准**（详见 [`AGENTS.md`](AGENTS.md)）：

- 曲库插件在 `manifest.json` 中声明 `"ui": { "home": "ui/index.html" }`，由 [`src/renderer/components/PluginCustomView.tsx`](src/renderer/components/PluginCustomView.tsx) 在沙箱 `<iframe>` 中挂载渲染。
- 宿主会自动同步当前主题（`light` / `dark`）、强调色 CSS 变量与全局背景状态，并注入只读桥接对象 `window.nora`：
  - `window.nora.player`：`playTrack`、`playTrackList`、`playPlaylist`、`togglePlay`、`next`、`previous`、`getState`
  - `window.nora.queue`：`enqueue`
  - `window.nora.library`：`setFavorite`、`addToPlaylist`、`openPlaylist`
  - `window.nora.catalog`：`getHome`、`search`
  - `window.nora.search`：`open`
  - `window.nora.sources`：`list`、`importFromUrl`、`activate`、`deactivate`、`reorderActive`、`testSource`、`removeSource`
  - `window.nora.ui`：`showToast`、`openSettingsSources`、`setOverlayVisible`、`setHeight`、`emit`
  - `window.nora.storage` / `window.nora.clipboard` / `window.nora.theme`

---

## 仓库结构

```text
NoraMusic-Desktop/
├── src/
│   ├── main/                 # Electron 主进程与核心宿主服务
│   │   ├── ai/               # AI 助手服务
│   │   ├── catalog/          # 曲库调度、Provider 注册与封面磁盘缓存
│   │   ├── cloud/            # 云账号、实体映射与云同步服务
│   │   ├── commands/         # 命令注册表
│   │   ├── contracts/        # IPC / 音频 / 插件协议契约
│   │   ├── distribution/     # ShipHub 集成与应用更新检查
│   │   ├── library/          # 本地音乐扫描、歌词解析与 SQLite Worker
│   │   ├── playback/         # 播放协调器、MediaBroker、DLNA、歌单导入
│   │   ├── plugin/           # 插件安装校验、权限、QuickJS 沙箱、LX 音源与商店
│   │   ├── runtime/          # 桌面运行时快照与 Topic 总线
│   │   ├── security/         # 凭据安全存储
│   │   ├── settings/         # 音频、网络、壁纸与偏好设置服务
│   │   ├── storage/          # 下载队列、标签写入与音频缓存管理
│   │   ├── together/         # 一起听 WebSocket 房间协议与服务
│   │   ├── windows/          # 多窗口管理与协议资源加载
│   │   └── __tests__/        # 主进程宿主 Vitest 测试集
│   ├── preload/              # 主窗口与音频页 Preload 桥接脚本
│   ├── audio/                # 独立音频引擎与音效处理
│   ├── renderer/             # React 19 前端页面、组件、状态与样式
│   └── shared/               # 跨进程共享 DTO、设置、快捷键与工具类型
├── scripts/                  # esbuild 构建脚本与多维度冒烟验证脚本
├── build/                    # 应用图标与 Windows NSIS 安装脚本
├── docs/                     # 技术设计、插件宿主设计与验收记录文档
├── electron-builder.yml      # macOS DMG / Windows NSIS & ZIP 打包配置
└── .github/workflows/        # 跨平台发布与自动化验收流水线
```

---

## 本地开发

### 环境要求

- **Node.js**（CI 使用 Node.js 26；请使用与当前 Electron / `node:sqlite` 兼容的新版本）
- **pnpm** `11.20.0`（已在 `package.json` 的 `packageManager` 中锁定）

### 安装依赖与启动

```bash
pnpm install
```

仅调试前端渲染层（浏览器模式）：

```bash
pnpm dev
```

构建并启动完整 Electron 桌面端：

```bash
pnpm build:desktop
pnpm start:desktop
```

---

## 测试与验收

改动主进程或渲染进程后，请先通过类型检查与单元测试：

```bash
# TypeScript 全量类型检查
pnpm typecheck

# 渲染进程单元测试（Vitest + Testing Library）
pnpm test

# 主进程与宿主服务单元测试（插件沙箱、播放、云同步、一起听等）
pnpm test:host
```

端到端冒烟验证（需同级存在 `NoraMusic-Plugins` 仓库以提供测试夹具）：

```bash
# 常规桌面端冒烟验证
node scripts/smoke-desktop.mjs

# 验证官方插件商店与测试签名路径
node scripts/smoke-desktop.mjs --official-store-preview
```

完整验收矩阵、CI 流程与平台实测记录见 [`docs/desktop-verification.md`](docs/desktop-verification.md)。

---

## 打包与发布

### 本地打包

在当前平台构建可执行安装包（产物输出至 `out/`，不自动发布）：

```bash
pnpm package:desktop
```

默认打包目标（见 [`electron-builder.yml`](electron-builder.yml)）：
- **macOS**：`arm64` DMG（`NoraMusic-<version>-mac-arm64.dmg`）
- **Windows**：`x64` NSIS 安装程序（`NoraMusic-Setup-<version>-x64.exe`）与便携 ZIP（`NoraMusic-<version>-win-x64.zip`）

### 自动发布工作流

向仓库推送符合 SemVer 规范的标签（例如 `v0.0.8`）会自动触发 [`.github/workflows/release.yml`](.github/workflows/release.yml)：

1. 从 Git Tag 同步 `package.json` 版本号。
2. 分别在 `macos-15` 与 `windows-2025` 上构建并打包安装包。
3. 汇总生成 `SHA256SUMS.txt` 并发布至 GitHub Releases。

如需启用正式代码签名与 macOS 公证，可在仓库 Secrets 中按需配置（未配置时自动跳过签名）：
- **macOS**：`MAC_CSC_LINK`、`MAC_CSC_KEY_PASSWORD`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`
- **Windows**：`WIN_CSC_LINK`、`WIN_CSC_KEY_PASSWORD`

---

## 相关文档与生态

- 仓库内文档：
  - [桌面端详细技术设计](docs/desktop-technical-design.md)
  - [插件宿主与 SDK 设计](docs/desktop-plugin-design.md)
  - [开发计划](docs/desktop-development-plan.md)
  - [开发与验收记录](docs/desktop-verification.md)
  - [仓库开发规则（AGENTS.md）](AGENTS.md)
- NoraMusic 生态仓库：
  - **[NoraMusic](https://github.com/mynora-dot/NoraMusic)**：Flutter 移动端客户端与 Go 云服务。
  - **[NoraMusic-Plugins](https://github.com/NoraMusic/NoraMusic-Plugins)**：曲库插件、音乐源插件、SDK 与打包工具。
  - **[NoraMusic-Prototype](https://github.com/NoraMusic/NoraMusic-Prototype)**：桌面端交互原型与视觉标注规范。
  - **[NoraMusic-Theme](https://github.com/NoraMusic/NoraMusic-Theme)**：`.noratheme` 主题开发套件与主题商店服务。

---

## 致谢与参考

- 本项目在桌面端交互、插件与工程打包设计上参考了 [澜音（CeruMusic）](https://github.com/timeshiftsauce/CeruMusic)，特此致谢。
