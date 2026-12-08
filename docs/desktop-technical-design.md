# NoraMusic 桌面端详细设计

方案设计 · 2026 年 12 月 8 日修订 · Electron + React / TypeScript + Node.js

以独立的 `NoraMusic-Desktop` 仓库交付 Windows 和 macOS 客户端。首版闭环是「导入本地文件即可播放」以及「安装曲库和音乐源 `.nmp` → 搜索 → 由选中的音源解址 → 播放」。单机资料库、应用窗口和插件运行均由桌面端负责。原型交接仅在文档中规划。

[桌面产品需求](../../NoraMusic/docs/noramusic-desktop-requirements.md) · [桌面原型](../../NoraMusic-Prototype/desktop-app-prototype.html) · [原型开发标注](../../NoraMusic-Prototype/PROTOTYPE-DEV-SPEC.md) · [插件宿主与 SDK](desktop-plugin-design.md) · [开发计划](desktop-development-plan.md)

## 1. 基线与范围

| 范围 | 设计决定 |
| --- | --- |
| 首发系统 | Windows 11 x64、Apple Silicon macOS。最低 macOS 版本由锁定的 Electron、签名包和最老候选设备实测决定。 |
| 首版 | 主窗口、迷你播放器、桌面歌词、系统媒体键与托盘。发现、跨曲库搜索、歌单详情、本地导入、收藏、自建歌单、最近播放。顺序、随机、单曲循环、队列与位置恢复。曲库和音乐源插件共用商店、权限、启停、更新及回退。一次选用一个源。洛雪启用后支持附加 LX 脚本。 |
| 后续迭代 | 下载及缓存管理、完整输出设备设置、DLNA、EQ、独占输出、歌词扩展、外部歌单导入、代理编辑、第三方澜音成品直装、AI / 识曲、一起听、云同步及应用自动更新。应用和插件的更新各有独立周期，插件更新在首版验收。 |
| 资料优先级 | 本轮 Electron 技术栈和前端范围以当前需求为准。视觉、术语和布局读原型，产品闭环和验收读桌面需求。差异按第 7 节的拟定规则接入。12 月 6 日的 Flutter 架构稿是历史方案。 |

原型两个 HTML 入口的内容一致，`mock-data.js` 提供视图样例，其中配置的 `media/` 在当前工作区缺失。集成、性能和发行验收准备可分发的音频样本、真实可装的 `.nmp`、已验证的 LX 脚本和服务端 Range 样本。

## 2. 工程与进程

```mermaid
flowchart LR
  A["React 主窗 / 迷你窗 / 桌面歌词"] <-->|"限定的 preload API"| M["Electron Main · Node.js"]
  M <-->|"命令和真实媒体事件"| E["独立可信音频页 · 单一 audio"]
  E -->|"nora-media 媒体句柄"| Media["MediaBroker"]
  M --> DB["资料库进程 · SQLite"]
  M --> N["受控 NetworkBroker"]
  M --> P["PluginHostSupervisor"]
  P <-->|"版本化消息"| J["独立运行进程 · QuickJS / WASM"]
  P --> N
  Media --> N
  Media --> F["经用户授权的本地文件"]
```

| 层 | 拥有的数据和职责 |
| --- | --- |
| `src/main/desktop` | 单实例、窗口与显示器、托盘、全局快捷键、文件对话框、启动和退出。为每个 `webContents` 注册角色。 |
| `src/main/app` | `CatalogService`、`PlaybackCoordinator`、`LibraryService`、`SettingsService`。处理命令、发布状态，串联仓储、插件、播放引擎。 |
| `src/main/infra` | `MediaBroker`、`NetworkBroker`、插件管理、SQLite 适配、文件扫描、诊断。大 ZIP、标签解析和同步数据库查询移到独立可信后台执行单元，插件脚本由专用进程执行。 |
| `src/preload` / `src/shared` | 每个窗口的桥接 API、DTO、IPC 参数校验和错误码。共享类型层保持平台无关，业务逻辑在对应服务中。 |
| `src/audio` | 打包的内部音频页，独立于可见窗口，持有一个 `HTMLAudioElement` 和 `MediaSession`。实例随应用存续。这个入口接收媒体句柄、执行引擎命令、上报媒体事件。 |
| `src/renderer` | 后续的 React 页面及组件。拥有关联路由、焦点、弹层、筛选和瞬时拖拽状态。数据通过组装 `DesktopClient` 接口接入。 |
| `packages/plugin-sdk` / `packages/plugin-runtime` / `fixtures` | SDK 类型和构建工具、运行时引导、授权测试样本。SDK 不依赖 Electron，宿主和作者使用同一份协议 schema。 |

工程以 `pnpm` 锁定依赖，保持 React 的 Vite 入口，另用 esbuild 打包 Electron 主进程、preload、音频引擎、SQLite worker 和插件 runner。SQLite 使用 Electron 自带的 `node:sqlite`，无需独立原生扩展。发布目标为 Windows x64 NSIS 安装包和 macOS arm64 DMG。依赖版本和平台验收状态见[开发与验收记录](desktop-verification.md)。[Node.js SQLite](https://nodejs.org/api/sqlite.html) · [electron-builder 打包目标](https://www.electron.build/v26/docs/targets/)

构建时分别产出主进程、preload、音频页、React 和 runner 入口。参考 CeruMusic 对应用产物和原生模块的打包清单，在两个目标包里核对 WASM、runner 入口、应用协议资源和必要的原生库。CI 分平台构建并执行安装包冒烟，发布时记录版本、架构、签名状态和校验摘要。[CeruMusic 打包配置](../../CeruMusic/electron-builder.yml)

UI 和音频页分别加载应用资源协议，仅音频页的 session 用 `protocol.handle` 注册 `nora-media`，媒体 scheme 声明支持流式响应。各窗口开启 `sandbox`、`contextIsolation` 和 `webSecurity`，关闭 Node 集成和 WebView。生产环境只加载打包资源，CSP 按角色限定脚本、媒体、图片与连接来源，应用页的外部导航由宿主处理。主进程检查 IPC 的顶层 frame、会话、来源和窗口角色，再校验参数。封面和歌词由宿主按数据类型处理，远程封面经受控请求与图片大小验证转为 `ArtworkRef`，插件的 HTML 和脚本不进入应用页面。[Electron 安全指南](https://www.electronjs.org/docs/latest/tutorial/security/) · [Electron 自定义协议](https://www.electronjs.org/docs/latest/api/protocol/)

## 3. 类型、IPC 和状态

```ts
type TrackKey =
  | { kind: 'local'; fileId: string }
  | { kind: 'remote'; platform: string; trackId: string }

type Quality = '128k' | '320k' | 'flac' | 'flac24bit'
type PlayMode = 'sequential' | 'shuffle' | 'repeatOne'
type CatalogScope = { kind: 'all' } | { kind: 'plugin'; pluginId: string }
type PlayStatus =
  | 'idle' | 'resolving' | 'loading' | 'buffering'
  | 'playing' | 'paused' | 'ended' | 'error'

interface PlayerSnapshot {
  revision: number
  playId: string | null
  track: TrackSummary | null
  status: PlayStatus
  mode: PlayMode
  positionMs: number
  durationMs: number | null
  seekable: boolean
  volume: number
  muted: boolean
  quality: Quality | null
  queueRevision: number
  error: DesktopError | null
}

type Result<T> = { ok: true; data: T } | { ok: false; error: DesktopError }
interface DesktopError {
  code: string
  message: string
  retryable: boolean
  traceId?: string
  action?: 'chooseSource' | 'openPlugins' | 'pickLocalFile' | 'grantPermission'
}
```

`TrackSummary` 包含 `key`、曲名、艺人、专辑、`durationMs`、`ArtworkRef` 和可选可用音质。`providerId` 记录查询归属。宿主登记共用的平台代码和 ID 规则，跨插件收藏按 `platform + trackId` 归并。自定义平台使用发布者命名空间。供 LX 兼容的 `sourceBindings` 是经校验的平台字段，由宿主持有。查不到字段时返回 `SOURCE_MISSING_BINDING`。时间统一用整数毫秒，分页游标为不透明字符串，队列条目另有 `queueItemId`，可区分同一曲目在队列中的不同位置。

| 命令族 | 首版主要命令 | 窗口可见范围 |
| --- | --- | --- |
| `app` / `window` | `bootstrap()`、窗口最小化/最大化、迷你切换、显示主窗、歌词显示与锁定 | 每个窗口返回该角色的初始化快照。原生窗口操作限定到所属窗口或明确定义的切换。 |
| `player` | `playTrack({ key })`、`playPlaylist({ id, shuffle })`、`pause()`、`resume()`、`next()`、`previous()`、`seek({ playId, positionMs })`、`setVolume({ volume })`、`setMode({ mode })` | 主窗全部。迷你与歌词窗只获得所需控制和只读状态。 |
| `queue` / `library` | `list`、`enqueue`、`move`、`remove`、`clearUpcoming`。目录选择和扫描取消，收藏设值、歌单增删改、歌单条目管理、最近播放分页。 | 资料库和队列编辑由主窗调用。迷你窗可设当前曲目收藏。 |
| `catalog` / `lyrics` | `search({ query, scope, cursor, requestId })` 启动查询并返回受理结果，进度与各曲库结果走 `catalog.searchChanged`。另有 `cancel({ requestId })`、`getDiscover`、`getPlaylist`、`getTimeline({ playId })`。 | 曲库面向主窗，歌词按角色提供全时间轴或当前行。 |
| `plugins` / `sources` | `plugins` 负责曲库与音源包的预检、安装、授权、启停、更新、回退、卸载和商店刷新。`sources` 列出已装音源，负责选用、取消选用、测试和洛雪附加脚本。 | 主窗。运行状态与私有权限记录由主进程维护。 |
| `settings` / `diagnostics` | `read`、按命名字段 `patch`、导出脱敏诊断。 | 主窗读写完整设置，其余窗口仅获取主题、字体和相关字段。 |

Preload 暴露固定方法与 `subscribe(topic, listener) -> unsubscribe`，事件传经过投影的 DTO。收到 `bootstrap` 前先订阅主题并暂存事件，快照之后只应用较新的版本，发现该主题缺口时重新读取快照。播放器关键状态使用 `revision`，进度使用独立 `positionSeq` 和 `playId`。可见窗口最高约 4 Hz，拖动预览在窗口内更新，松开时提交一次 `seek`。以 `queueRevision` 校验拖放重排。对可能重发的队列和歌单增删命令使用 `commandId` 去重。插件与音频引擎消息分别绑定运行代次，需要停止工作时由主进程确认取消。

| 错误 | 窗口反馈 |
| --- | --- |
| `SOURCE_REQUIRED`、`SOURCE_UNSUPPORTED_PLATFORM`、`SOURCE_MISSING_BINDING` | 无已装音源时使用 `openPlugins`。已装但未选用时使用 `chooseSource`。平台或字段不支持时显示原因并保留切源操作。 |
| `CATALOG_PARTIAL_ERROR` | 展示有效结果，为失败曲库显示可重试的状态。 |
| `MEDIA_UNSEEKABLE`、`LOCAL_FILE_MISSING` | 分别禁用 seek 并继续播放，或提供文件重定位入口。 |
| `PLUGIN_PERMISSION_REQUIRED`、`PLUGIN_UPDATE_FAILED` | 跳转对应插件详情，显示需授权的能力、当前版本及可继续使用的状态。 |
| `STALE_REVISION`、`CANCELLED` | 前者读取最新快照，后者结清加载状态。 |

## 4. 搜索、发现和播放

### 4.1 曲库和音源的路由

`CatalogService` 按已启用插件的能力建索引。单曲库查询只请求该插件内符合条件的 Provider。「全部曲库」并行查询，默认同时发起最多 3 个任务，总时限 8 秒，未开始或未完成的来源到时都返回可重试错误。窗口发新查询或切换筛选时取消旧请求，按窗口、`requestId` 和 Provider 代次丢弃旧响应。每家返回独立的 `loading / ready / empty / error`，可单独重试。跨曲库结果按固定来源顺序合并，同平台同 ID 去重，保留各 Provider 的来源信息。已提交的分页保持稳定顺序。下一页游标保存各 Provider 的独立游标和完成状态，绑定关键词、筛选及曲库版本。单源失败保留该源原游标，重试时与当前结果去重。索引变化后刷新分页，并保留当前会话里仍可用的来源结果。

同一曲目在聚合结果中归并各来源声明的音质。资料库收到单曲库结果时，保留本次查询未覆盖的来源及已知音质，避免切换筛选后影响收藏或在线解址。播放时取曲目与当前音乐源能力的交集。

发现页按 `discover` 实际声明展示栏目，榜单或歌单缺少能力时用原型空态。首发样本至少提供搜索、歌单详情和一个真实发现栏目。歌单分页中的歌曲走同一曲目标识、同一播放入口。没有已启用曲库时，页面提供插件中心入口，本地资料库保持可用。

### 4.2 播放状态

```mermaid
stateDiagram-v2
    [*] --> idle
    idle --> resolving: 新播远程曲目
    idle --> loading: 新播本地文件
    resolving --> loading: 获得有效媒体句柄
    loading --> playing: 引擎确认出声
    loading --> paused: 用户暂停或恢复会话位置
    playing --> buffering: 等待数据
    buffering --> playing: 引擎恢复
    playing --> paused: 暂停
    paused --> playing: 已加载引擎确认播放
    playing --> ended: 自然播完
    ended --> resolving: 远程下一首
    ended --> loading: 本地下一首或单曲重播
    resolving --> error: 无音源或解析失败
    loading --> error: 加载失败
    buffering --> error: 流失效且恢复失败
```

| 情形 | 规则 |
| --- | --- |
| 选曲与切歌 | `PlaybackCoordinator` 按命令顺序生成新的 `playId`，暂停前一首、取消旧请求并废弃旧的引擎事件。解析和开流在队列之外异步执行，暂停、切歌和取消可继续处理。返回后核对 `playId`、引擎连接代次和该次解析的 `sourceEpoch`。应用内播控、系统媒体键和歌词点击共用同一条命令路径。 |
| 本地或在线 | 本地根据 `fileId` 打开经授权文件，在线播放使用当前选中的音乐源，按洛雪 LX 或澜音 v3 协议解址。以偏好音质为上限，在曲目音质与音源能力的交集中向下尝试。曲库未提供音质时以音源声明为候选。权限、无平台能力和取消等错误直接返回。解析和加载期间收到暂停只改变播放意图，加载完保持暂停。播放与缓冲状态来自引擎事件。 |
| 切换当前音源 | 候选握手成功才替换当前音源并递增 `sourceEpoch`。取消旧解析后，仍有播放意图时使用新源重新解析同一首。已出声的歌可继续使用旧的有效媒体会话直到本次播放结束。用户显式停用或撤销旧音源权限时，撤销归属该音源的媒体会话并停止对应在线流。本地不依赖音源。 |
| 失效与恢复 | 临时 URL 过期或上游在拉流时返回 `401/403`，同一 `playId` 最多重新解析一次。队列、播放位置和暂停意图保留。恢复失败展示重试或换源入口。 |
| 队列与历史 | 播放整张远程歌单时先读取有界分页，成功后一次替换待播。改选曲目、切歌、暂停或继续播放会取消尚未完成的加载。加载失败时保留原队列。随机播放采用一次洗牌并持久化当前顺序。自然结束时消费队列，单曲循环只影响自然结束。手动上一首用独立的回退栈，可把旧当前曲放回待播。清空只影响待播。队列耗尽保持末首结束态，某首加载失败后用户可重试或跳过。实际开始播放后才记历史，每个 `playId` 最多一次。 |
| 启动、休眠和崩溃 | 启动恢复队列、模式、音量、当前曲目和最近位置，状态为暂停。休眠和唤醒通知会取消在途解址并释放媒体连接和 LX 解址缓存，保留激活的音源、当前曲目、队列和进度。音频进程崩溃后同样保留播放快照。用户继续播放时重新建立连接，必要时重建音频进程，并从保存的位置续播。 |

`AudioEngine` 适配接口包含 `load(playId, mediaRef, positionMs)`、`play`、`pause`、`seek`、`setVolume`、`unload` 和 `subscribe`。音频页把 `playing / waiting / seeked / ended / error` 与 `positionMs / durationMs / seekableRanges` 归一为带引擎代次、`playId` 和递增序号的事件。每次 load 绑定新的媒体引用，旧事件在音频页和主进程分别核对。若引擎报告无法播放，主进程结合 `MediaBroker` 的同一会话错误区分过期、网络失败与格式不兼容。双端验证隐藏音频页首次播放和从系统媒体键触发的播放。

### 4.3 媒体、Range 和歌词

- 主进程解析出的 `MediaDescriptor` 只保留在宿主，包含本地授权文件引用或受验证的上游 URL、允许的请求头、音质、归属、有效期。`MediaBroker` 向独立音频页签发随机媒体句柄，将请求绑定到该音频 session、归属和 `playId`。切歌、撤权及到期都会关闭对应的读流和在途请求。处理媒体请求的 session 只加载应用自带音频页。[Electron 自定义协议](https://www.electronjs.org/docs/latest/api/protocol/)
- 本地以流读取，并按文件长度处理单段 Range。远程把 Range 转交给上游，保持 `200/206/416` 的语义及长度、`Content-Range`。每次重定向重新校验目的地，敏感头只在授权的目标 origin 使用。流处理采用背压及取消，避免整曲读入内存。如果上游忽略 Range 并返回完整音频，或明确声明 `Accept-Ranges: none`，宿主允许顺序播放和从头重播，同时将该媒体会话标为不可拖动。双端安装包实测 MP3、AAC/M4A、FLAC、请求头和 Range。首发音源如需要额外格式，先用同一接口验证再决定是否增加引擎适配。[HTTP Semantics §14](https://www.rfc-editor.org/rfc/rfc9110.html#name-range-requests)
- 统一歌词数据为排序后的 `LyricLine { startMs, endMs?, text, translation?, words? }`。内嵌标签、同目录同名 LRC 和 Provider 随曲提供的歌词可进入解析器，选定优先级为手动关联 → 同名 LRC → 内嵌 → 曲库。歌词请求以 `playId` 隔离，切歌或 seek 后按真实播放位置二分查找当前行。V1 验收逐行、存在时显示翻译、偏移校正和无词空态。逐字数据预留给后续显示。

## 5. 本地数据与恢复

SQLite 位于 Electron `userData/desktop/library.sqlite`。一个可信 worker 持有写连接，使用约束、事务、WAL 和 `user_version`。批量导入、目录扫描和媒体标签解析分批提交，报告可取消的进度。已有数据的 v0 库在迁移前通过 SQLite 备份接口生成 `library.sqlite.before-v1.sqlite`，通过 `quick_check` 后才开始迁移。迁移失败会回滚并保留备份。损坏或不兼容的库由宿主报错，按验收记录中的流程保留原库再恢复。[SQLite WAL](https://www.sqlite.org/wal.html) · [SQLite Backup API](https://www.sqlite.org/backup.html) · [恢复说明](desktop-verification.md)

| 表或文件区 | 主键与写入规则 |
| --- | --- |
| `tracks` / `local_files` / `library_roots` | `tracks` 加唯一曲目标识约束。目录授权后生成 `rootId`，文件生成持久 `fileId`，按平台规范化路径去重。绝对路径和文件尺寸只在宿主存储，打开时确认真实路径仍位于授权根目录，跳过目录软链及不认识的格式。缺失文件先标记，支持重新定位并保留 `fileId`。 |
| `favorites` / `playlists` / `playlist_items` | 喜爱按曲目标识唯一，系统歌单从收藏投影。自建歌单用 UUID，歌单内同一曲目去重，顺序以显式位置记录。插件卸载、网络断开或文件缺失时保留曲目快照和歌单。 |
| `play_history` / `queue_items` / `player_state` | `playId` 幂等。队列和当前项变动同事务写。切歌、暂停、seek 和退出时保存位置，播放中每 5 秒保存一次。 |
| `settings` / `schema_migrations` | 按键校验及版本迁移，记录主题、窗位、关闭行为、热键等本机设置。云账号及插件授权各走专用存储。 |
| 插件数据 | SQLite 中保存已装版本指针、来源、授权、诊断和分版本 KV。实际包用不可变摘要目录保存。主程序迁移与插件升级恢复规则见[插件设计](desktop-plugin-design.md)。 |

表索引围绕 `trackKey`、`playlistId + position`、`playedAt` 和 `queueItemId` 设置。进度保存使用最新序号覆盖，避免较慢的定时写回覆盖新位置。数据库迁移前保存一份可恢复快照，应用升级时先迁移再恢复插件。目标发行包测试上一个版本的数据升级和升级中途退出。

用户拖入文件时，由受限 preload 从真实 `File` 对象取得文件引用并交宿主，再通过导入预检。下载、安装确认和导入引用与主窗绑定并有有效期。前端得到公开元数据和导入结果。恢复、错误和诊断中使用路径的显示名或短标识。[Electron `webUtils`](https://www.electronjs.org/docs/latest/api/web-utils)

云同步后续通过 `CloudAdapter` 对接现有 Go 服务及移动端协议，收藏、歌单、最近播放优先。结构化状态与播放事件分开，保存的曲目标识延续到后续同步。设备目录、插件包、权限、激活态及凭据保持设备本地。首版安装包可离线启动和使用资料库。[现有 Go 路由](../../NoraMusic/backend/internal/server/server.go#L92) · [NoraMusic 云同步 v2](../../NoraMusic/docs/noramusic-cloud-sync-design.md)

## 6. 桌面窗口和系统集成

| 功能 | 实现与边界 |
| --- | --- |
| 主窗与托盘 | 单实例。主窗口最小化继续播放。关闭行为读「关闭时最小化至托盘」，确认可用的恢复入口后才隐藏。托盘的退出走一次有界保存流程。二次启动恢复主窗。 |
| 系统标题栏 | 用平台原生按钮或合适的 Electron 标题栏覆盖，保留原型给标题栏预留的空间。最小化、最大化、系统全屏与沉浸播放分开，迷你播放器走独立命令。Windows 验收系统贴靠与 DPI，macOS 验收系统菜单、全屏和多桌面。 |
| 迷你播放器 | 独立窄窗口，参考原型 380 px。主窗与迷你窗共用播放器状态，切换窗口不重开音频。点封面回到主窗的沉浸页，搜索快捷键可恢复主窗和焦点。 |
| 桌面歌词 | 独立透明置顶窗口。未锁时可拖动、编辑样式，窗位按显示器工作区及 DPI 钳制。锁定调用 `setIgnoreMouseEvents` 启用穿透，通过托盘、主窗口或可用的全局快捷键解锁。悬停胶囊可作辅助显示，穿透时以这三个有效入口为准。 |
| 系统播放 | 由音频页的 `MediaSession` 提供播放动作和播放信息，按正式安装包的双端结果决定是否补 Windows SMTC 或 macOS Now Playing 适配。一个应用只对外发布一个媒体会话。全局快捷键由主进程注册，系统冲突时保留原有配置并提示。 |

CeruMusic 的原生媒体方案可作为平台适配参考。Nora 首周先验证基础播控、曲目状态及锁屏或后台触发，按结果确定需要补充的系统接口。[CeruMusic 原生媒体集成](../../CeruMusic/docs/native-media-integration.md) · [Electron BrowserWindow](https://www.electronjs.org/docs/latest/api/browser-window) · [Electron globalShortcut](https://www.electronjs.org/docs/latest/api/global-shortcut) · [Media Session 规范](https://w3c.github.io/mediasession/)

## 7. 前端接入规划

前端团队可先使用内存实现的 `DesktopClient` 在隔离测试中消费冻结的 DTO，联调时通过另一实现接入 preload。React 路由保存 `view / playlistId / discoverTab / settingsTab` 和列表滚动点。播放器进度、队列、搜索、插件状态分别选取所需的订阅字段，避免整页重渲染造成输入框失焦、唱盘转动重置或歌词滚动跳变。视觉细节以原型的主题变量、图层次序、断点和动效为准。后续移植时复用可分发的 CSS、SVG 和视觉资源，把内联事件和样例数据分别换成组件事件及 `DesktopClient` 调用。

| 原型入口 | 接入规则及验收重点 |
| --- | --- |
| 左侧搜索、发现三分页 | 聚焦搜索不跳页，输入或 `Enter` 后检索，支持输入法候选。单曲库失效时保留其余结果，全部停用时提供插件中心入口。顶部登录和识曲为后续入口。 |
| 曲目行、歌单、收藏、最近播放 | 共用曲目操作协议。曲目菜单支持立即播放、下一首、收藏、添加到歌单和上下文移除。未来下载项由能力控制。原型「全部本地」接入真实导入的本地资料库。 |
| 播放岛、待播抽屉、沉浸播放 | 播放岛读取真实音质和进度，时长缺失时显示未知。拖动时使用本地预览，提交后以引擎确认位置为准。全屏歌词、唱盘和抽屉共享 `playId`，按原型处理焦点返还和分层 `Esc`。 |
| 迷你窗、桌面歌词 | 见第 6 节。原型模拟浮层用于外观对照，正式版验收额外覆盖失焦、切换显示器、播放不中断和鼠标穿透解锁。 |
| 设置 → 音乐源 | 保留侧边栏入口。使用 `sources.installHint` 显示无插件提示和「前往插件商店」。列表按 `pluginState` 展示已装未启用、待授权、可选用或故障。选用与测试调用 `sources`，权限和版本管理进入对应插件详情。任意时刻最多一个当前源。启用洛雪后显示附加脚本导入。 |
| 设置 → 插件中心 | 采用实际原型的四个页签「已安装 / 插件商店 / 更新 / 商店源」。新增 `kind: 'source'` 分类。由音乐源跳入时选中「插件商店」页签和「音乐源」分类，按提示中的 `repoId` 定位官方源。安装与启用分别操作。更新独立于卸载，批量更新逐项反馈。 |
| 设置 → 外观、音频与播放、歌词、快捷键、系统 | 首发接主题和基础外观、音质/音量/播放模式、逐行歌词样式、核心快捷键及关闭行为。外观的动态壁纸、专业 EQ、A/B 输出和高级音效留给后续阶段。 |
| 下载与存储、网络与代理、AI 助手、云同步、一起听 | 继续以这些原型为后续交接输入。首版由宿主能力控制入口状态，具体停放方式随正式前端任务定版。 |

界面验收覆盖原型 `1180 / 1040 / 960 / 920 / 780 px` 附近、两种主题和至少一档系统文字放大、高 DPI、缩放和多显示器。键盘可完成搜索、点播、队列、插件授权和歌词解锁。列表的悬停操作也能用焦点触达。弹窗关闭后归还焦点，搜索状态对读屏可感知并控制播报频率，减少动态效果或透明度时采用原型规定的退化样式。[原型无障碍标注](../../NoraMusic-Prototype/PROTOTYPE-DEV-SPEC.md#8-响应式断点与无障碍底线) · [仓库 UI 指南](../../NoraMusic/skills/ui-ux-pro-max/SKILL.md)

音乐源的前端交接以宿主快照为准。`plugins.list`、`plugins.changed` 及主窗初始化会传 `kind: 'source'`。`sources.list` 和 `sources.changed` 返回 `originType: 'plugin'`、`pluginId`、`pluginState` 及可选的 `installHint`。前端任务同步共享声明、商店分类和导航。未配置公钥的构建也可按 `installHint.repoId` 定位官方仓库，显示其 `lastError`。已启用的商店源没有条目时，显示索引加载结果并允许刷新。验收覆盖空商店、待授权、可选用、已选用和卸载后状态。安装和授权完成后可返回音乐源页选用。[宿主类型](../src/main/contracts/plugin.ts)

| 快照或播放结果 | 音乐源页和入口的处理 |
| --- | --- |
| 有 `installHint` | 保留侧边栏。使用 `message` 提示安装洛雪或澜音。「前往插件商店」将商店定位到 `repoId` 和 `kind: 'source'`。首次启动和卸载最后一个源均走此状态。播放失败返回 `SOURCE_REQUIRED` 和 `action: 'openPlugins'` 时复用同一入口。 |
| 已装但 `pluginState` 尚未就绪 | 列出插件。缺少权限或未启用时按 `pluginId` 打开插件详情。故障状态展示插件诊断。 |
| `pluginState: 'ready'` | 支持选用、测速和查看结果。根据 `activeSourceId` 显示唯一当前源。全部未选用时，`SOURCE_REQUIRED` 的 `action: 'chooseSource'` 定位本页。 |
| 洛雪已启用并有附加脚本 | 显示原有脚本、授权状态和测速入口。卸载洛雪后隐藏附加脚本，重装并启用后根据新快照恢复展示，再由用户选用。 |
