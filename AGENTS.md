# NoraMusic-Desktop 仓库规则

本文件适用于 `NoraMusic-Desktop` 的开发、重构、测试与审查任务。用户在当前任务中明确给出的要求优先于默认工作流。

## 1. 插件主页单一 UI 标准（强制）

- **唯一标准**：桌面端所有曲库插件主页**只允许使用自定义 UI 模式**（插件 `manifest.json` 声明 `"ui": { "home": "ui/index.html" }`，由 `src/renderer/components/PluginCustomView.tsx` 承载渲染）。
- **禁止第二套标准**：
  - 严禁重新引入或恢复声明式 `HomeContent` / `HomeNode` 前端渲染模式。
  - 严禁在桌面端 CSS（`app-overrides.css`、`prototype.css` 等）中为单个曲库插件编写主页布局、卡片样式或动效。
  - 每个曲库插件的主页 HTML / CSS / JS、视觉风格、排版、筛选交互与悬停动效，均由插件包内的 `ui/index.html` 自行负责，不同插件可以拥有完全不同的界面。
- **宿主与插件边界**：
  - 桌面端只提供 `PluginCustomView` 沙箱容器、`window.nora` 桥接 API（数据调用、播放控制、歌单/收藏操作、主题变量同步、Toast 提示）以及底层安全网络/封面/KV 代理。
  - 插件前端通过 `window.nora.catalog.*` 从自身 `index.js` 拉取授权数据，通过 `window.nora.player.*` / `window.nora.library.*` / `window.nora.ui.*` 触发宿主能力。

## 2. 质量与验证

- 任何涉及渲染进程或主进程的改动，完成后必须运行 `tsc --noEmit` 与相关 Vitest 测试。
- 禁止使用破坏性 Git 命令覆盖用户未提交改动。
