# NoraMusic 桌面端开发与验收记录

2026 年 12 月 7–8 日 · Windows x64（构建号 `26300`） · Electron 45.6.1 · Node.js 26.14.0（构建环境）

| 计划编号 | 当前证据 | 待验收 |
| --- | --- | --- |
| E01、E02 | Windows x64 NSIS 构建成功。提取包内程序，打开 React 窗口，通过生产入口恢复 SQLite 并执行 QuickJS 查询。TypeScript 类型检查通过。 | macOS arm64 构建、启动、系统媒体键。 |
| L01、A01 | Windows Electron 通过 MP3、AAC/M4A、FLAC、WAV 实际出声，中文目录、去重、文件重定位、收藏、歌单、队列、歌词及位置重启恢复。Windows 包验证了旧库迁移及备份读取，宿主测试验证了失败回滚。 | 干净设备上的格式矩阵、长时与性能复验。 |
| P01、P02 | 使用 `NoraMusic-Plugins` 构建签名 `.nmp`。TypeScript SDK 示例编译后以签名包导入，宿主可搜索、获取推荐和歌单详情。已有测试覆盖商店和本地安装、授权、撤权、下载失败、摘要及签名不符、候选迁移失败、更新新增权限、版本与 KV 回退。不同发布者的同 ID 包不会进入更新。候选 `setup` 超时后对应的 `NoraMusic plugin runner` 进程退出，已安装版持续可检索。两个曲库的首版和升级成品均通过发布校验，桌面用内置公钥验签、升级、回退并从缓存恢复。 | 使用正式签名和索引验证公网发布。 |
| P03 | 两个曲库完成搜索、分页、发现与歌单。慢来源超时，快来源先返回，失败来源可单独重试。无权请求和超过 512 KiB 的响应只影响相应来源。更换查询和筛选会取消旧来源，旧查询不会发布完成事件。同平台同 ID 的曲目归并来源与音质，跨曲库共享收藏，切换筛选后仍可按已知音质播放。封面撤权后退回占位图。 | macOS 复验两曲库搜索和播放。 |
| X01、X02 | 洛雪与澜音 `.nmp` 各通过两曲库播放、Range 拖动、重启和独立测速。慢测速期间可点播。撤权取消测速和解址，停止相关播放。已启用洛雪时，附加脚本文件与 URL 导入、授权和切换均通过。上游返回 HTTP 403 后重新解址并恢复播放。 | 正式签名包的公网实播、macOS 复验及其它首发脚本的兼容矩阵。 |
| S01 | 播放状态与窗口切换、桌面歌词锁定和解锁通过宿主联调。当前 Windows 向导包关闭到托盘后，系统媒体会话的暂停、播放、下一首命令作用于同一队列。 | Windows/macOS 物理媒体键、跨屏和歌词窗交互。 |
| Q01、R01 | 24 项宿主测试、5 项插件工具测试通过。从 Windows 向导包提取 NSIS 载荷并启动。强退前写入歌单，重启从 SQLite WAL 恢复歌单、收藏、插件版本和已激活 LX。另用临时安装标识完成 Windows 每用户安装、升级、卸载和重装。 | 使用正式应用标识在干净设备完成安装生命周期，运行 macOS arm64 DMG，验证两平台签名和 macOS 公证。 |

上一次 Windows 安装验收时，前端 121 个文件的路径和 SHA-256 与基线一致。随后工作区已有新的前端样式和品牌资源，本次官方源联调按当时的工作区构建进行。

前一份迁移候选为 `out/host-migration-20261207/NoraMusic Setup 0.1.0.exe`，SHA-256 为 `602dbf0ec7fdb19e21eba96f3b89a392ff8c8e9cb0f5e27caa51676cf2519d2a`。当前工作区重新构建的向导包为 `out/host-assisted-20261207/NoraMusic-Setup-0.1.0-x64.exe`，SHA-256 为 `6fc6c6f15db5ae19cdde8d42a553fe1dce7feb9f35565db61c2a0f9432d2a58`，状态为未签名。两次验收均使用独立临时资料目录和从 NSIS 提取的程序。提取时先解出安装器内的 `app-64.7z`，再解出并启动 `NoraMusic.exe`。

Windows 安装生命周期另用同一份桌面构建生成两个测试安装器，共用一个专门供本次测试使用的应用标识、产品名、菜单名和快捷方式名。`0.1.0` 首次启动时资料库为空。升级到 `0.1.1` 后，本地资料库、收藏、歌单、已安装曲库及当前 LX 均可读取，曲库可搜索，本地曲目可播放。标准卸载移除程序和注册表记录，重装后同一资料库可继续播放。带 `--delete-app-data` 的显式清理移除测试资料，原始音频仍在音乐目录。回归结束后确认没有测试资料目录、临时提取目录或 NoraMusic 进程残留。[Windows 安装生命周期脚本](../scripts/smoke-win-installer.mjs)

插件联调使用合成音频和可控的网络响应。2026 年 12 月 7 日晚（北京时间）复查，公开索引、LX 脚本及样本音频均可读取。样本音频对 `bytes=0-127` 返回 HTTP 206 和 `Content-Range: bytes 0-127/128044`。公开索引仍有 0 条记录，GitHub Release 也有 0 条记录。实际运行 `--live-https` 时，本机 DNS 返回 `198.18.0.0/15` 保留地址，宿主的正式 HTTPS 网络代理拒绝连接。公开资源的响应头已核对，正式宿主仍需在能解析到公开地址的网络复跑。

Windows Electron 复现了失败迁移留下 `.nmp` 的问题。调整后，迁移失败、`setup` 超时和保留数据后的重装失败均未在 `plugins/artifacts` 留下候选包。测试在临时 SQLite 库中触发提交失败，确认宿主清掉已写入的候选包、保留当前版本，故障解除后可以再次更新并读到卸载前的私有数据。重启会清理测试注入的遗留包，仍可回退到上一版并恢复对应数据。类型检查、23 项宿主测试、普通冒烟及官方源预览均通过。[插件回归测试](../scripts/smoke-plugins.ts)

Windows Electron 冒烟模拟休眠和唤醒通知。在线播放会暂停，进行中的 LX 解址会取消。唤醒后保留所选音源和播放位置，继续播放会重新请求音频并实际出声。另通过 Electron 让隐藏音频进程崩溃，验证主窗仍可操作、曲目和队列保留，继续播放时新音频进程能从原位置出声。物理设备的休眠与唤醒待实测。[桌面冒烟测试](../scripts/smoke-desktop.ts) · [LX 回归测试](../scripts/smoke-plugins.ts)

Windows Electron 验证两页远程歌单共三首依次入队并播放首曲。第二页请求失败时保留原曲目和队列。等待第二页时切换为单曲播放，会取消上游请求并保留新选曲。[歌单播放回归测试](../scripts/smoke-plugins.ts)

2026 年 12 月 8 日，Windows Electron 复现了上游忽略 Range 时 Chromium 仍报告可拖动的情况。修复后，完整响应可以正常出声，拖动命令返回 `MEDIA_UNSEEKABLE`，自然播完后可从头重播。切回返回 HTTP 206 的媒体时恢复可拖动状态。WAV、MP3、AAC/M4A 和 FLAC 的本地实际出声也通过。[在线播放与本地格式回归测试](../scripts/smoke-plugins.ts)

在本机 Ryzen 7 8845HS、系统报告约 31 GiB 物理内存、2560 × 1440、150% 缩放的环境中，使用上述 Windows 包和含 3,000 首本地 WAV、两个启用曲库的临时资料库测量。10 次新进程启动到主窗挂载并成功返回初始快照，p95 为 **725 ms**。20 次本地选曲到音频引擎确认播放的 p95 为 **29 ms**。测量保留操作系统文件缓存。最低支持设备和 macOS 尚未测量。

Windows Electron 宿主完成 30 分钟稳定性运行，共 109 轮本地与在线切歌、歌词窗锁定与解锁、曲库启停及 LX 激活与停用。每轮结束时插件进程不超过两个，媒体句柄和待完成的解址均归零，宿主事件订阅数维持 10。

在插件仓库运行 `npm ci --ignore-scripts` 安装 TypeScript 示例的编译依赖。在桌面仓库运行 `pnpm test:host` 和 `pnpm build:desktop`，然后用 `node scripts/smoke-desktop.mjs` 验证宿主。`--ffmpeg ffmpeg` 额外生成并验证 MP3、AAC/M4A、FLAC。`--packaged <绝对可执行文件路径>` 额外验证打包入口。Windows x64 可加 `--windows-installer` 复跑完整安装生命周期，可与 `--packaged` 一起使用。Windows 交互桌面还可用 `--packaged <路径> --windows-media` 验证托盘中的系统媒体会话。`--live-https` 在功能验证结束后启动公网 Range 探针。单独用 `--packaged <路径> --performance` 复测启动和切歌，或用 `--soak-minutes 30` 测宿主长时运行。`NORA_PLUGINS_ROOT` 可指定插件仓库位置，默认使用同级的 `NoraMusic-Plugins`。

构建桌面端后，单独运行 `node scripts/smoke-desktop.mjs --audio-cache` 可复测音乐缓存。脚本用同一份临时配置启动两次静音 Electron。首次用本地生成的 WAV 模拟音源，检查一次 Chromium Range 请求能完成播放和缓存写入。重启后禁用在线解析，检查 SQLite 恢复、离线续播、清理期间拖动进度和释放文件后的空间回收。此测试不访问公网音源。

工作流在两平台运行官方源预览，检查 Windows NSIS 双层解包和安装生命周期，以及 macOS arm64 DMG 校验、挂载、复制和启动。YAML 结构及两端脚本语法已检查。Windows 安装命令在本机使用上述候选包和 `public_range=false` 运行通过。GitHub Actions 和 macOS 实机结果待取得。需要验证公网传输时可启用 `public_range`，该探针验证 HTTPS Range 响应，正式商店从安装到播放按下文验收。[Desktop verification](../.github/workflows/desktop-verification.yml)

工作流接受 `NoraMusic-Plugins` 的提交或标签。2026 年 12 月 7 日晚（北京时间）复查，插件仓库的公开 `main` 已有样本文件，GitHub 的桌面仓库公开 API 返回 HTTP 404。使用有访问权限的桌面仓库，将含工作流的提交放到默认分支，并提供插件仓库的提交或标签后可触发。若插件仓库为私有仓库，可配置 `NORAMUSIC_PLUGINS_READ_TOKEN` 以只读方式拉取样本。工作流上传两平台的测试安装包。

## 官方插件源

2026 年 12 月 8 日，Windows Electron 使用临时 Ed25519 公钥验证离线曲库、在线曲库、洛雪音源和澜音音源的首版和升级包。四份包均通过索引同步、下载验签、启用和授权、升级及回退。洛雪和澜音各自播放两个曲库的结果并拖动进度。重启后恢复官方索引、插件版本、权限与上次选中的澜音。执行 `node scripts/build-desktop.mjs` 和 `node scripts/smoke-desktop.mjs --official-store-preview` 可复跑。

同日运行 `node scripts/smoke-desktop.mjs --ffmpeg ffmpeg`。确认无音源插件时返回官方商店入口。已安装源需要授权、启用并选用后才能播放。停用无关源后当前播放继续。撤销当前源的媒体权限会结束相关播放。撤销澜音解址权限会取消正在执行的 HTTP 请求。澜音返回未经授权的媒体地址时，宿主在建立连接前拒绝。洛雪附加脚本通过文件和 URL 导入。删除无关脚本时在途解址继续，切换当前源时旧请求取消。23 项宿主测试和 5 项插件工具测试通过。

2026 年 12 月 8 日补测 T05。使用同一测试发布者签名的两个候选包，分别触发洛雪握手超时和澜音注册音质与清单不符。两次更新均被拒绝，已安装版本、摘要、授权、选源及回退记录保留，缓存无候选包。当前播放持续出声并推进进度，随后可播放另一曲库的结果。换用通过握手的候选包后，可以正常更新、回退和重启恢复。24 项宿主测试、5 项插件工具测试和 Windows Electron 功能冒烟均通过。[官方源冒烟测试](../scripts/smoke-official-store.ts)

同日补测 T06，复现澜音测速卡住时点播也在等待。将测速放到临时实例后，澜音测试仍在等待网络响应时，点播已在 Electron 中出声。撤销媒体权限后，测试请求取消，测试进程退出，相关的播放暂停。洛雪和澜音测试各完成一次 `bytes=0-0` 读取，测试前后的选源一致。[插件回归测试](../scripts/smoke-plugins.ts) · [官方源冒烟测试](../scripts/smoke-official-store.ts)

同日补测 T05 的播放中版本切换。洛雪和澜音各自播放时拖到 3 秒，升级后请求新版的 `tone-alternate.wav`，回退后再次请求旧版的 `tone.wav`。两次切换都从切换前的位置继续播放。[官方源冒烟测试](../scripts/smoke-official-store.ts)

同日补测移除最后一个音乐源。卸载洛雪后，宿主清除当前选择，`sources.list` 与在线点播返回官方商店指引，本地播放仍出声且进度继续推进。重装并授权、启用洛雪后，先前保存的 LX 附加脚本和授权恢复显示，手动选用后能再次出声。再次卸载洛雪会暂停正在通过该脚本播放的在线曲目。[插件回归测试](../scripts/smoke-plugins.ts)

同日从 GitHub API 确认旧地址 `mynora-dot/NoraMusic-Plugins` 指向 `NoraMusic/NoraMusic-Plugins`。宿主索引、样本、发布校验和 CI 已统一使用仓库现名。宿主使用新地址重新同步，刷新失败时可继续读取缓存。没有配置公钥的构建仍有官方仓库记录，音乐源入口可定位它并显示暂不可用的原因。公开索引和 GitHub Release 各有 0 条记录。匿名 HTTP 探针读取新地址的样本并收到 `206` 和 `Content-Range: bytes 0-127/128044`。本机 DNS 对该域名返回 `198.18.0.75`，正式宿主拒绝该地址，`--live-https` 仍待在其它网络复验。

公开发布四份签名包后，在插件仓库用 `verify-release --check-downloads` 核对实际下载内容，再更新公开索引。随后执行 `node scripts/smoke-desktop.mjs --live-official-store <正式发布者公钥记录文件>`。命令使用桌面构建同样的公钥格式和正式 HTTPS 网络代理，核对四份 `.nmp` 下载、两种音源和双曲库播放、上游 HTTP 206 和拖动，并输出版本与包的 SHA-256。正式升级验收在实际安装包中先装已有版本，随后发布新版本，再同步、更新和回退。[官方源冒烟测试](../scripts/smoke-official-store.ts) · [插件发布步骤](../../NoraMusic-Plugins/README.md#签名及归档)

## 干净设备与发布验收

1. 在 Windows 11 x64 与 Apple Silicon macOS 的干净系统记录版本、架构、安装包 SHA-256 和签名状态。Windows 使用 Authenticode 验证签名。macOS 用 `codesign --verify --deep --strict` 验证应用签名，用 `xcrun stapler validate` 验证分发载体的公证票据。
2. 安装首个候选后导入样本、建立歌单和收藏、启用签名曲库并激活 LX。记录曲目、歌单及插件 ID。覆盖安装第二个候选并核对相同数据和播放恢复。复测实体媒体键、窗口跨屏及桌面歌词交互。
3. 卸载后核对安装文件和用户资料。当前 Windows 采用每用户单击安装，标准卸载保留用户资料。macOS 从「应用程序」移除 `.app` 后，用户资料仍在独立目录。需要清空时，先退出应用，归档并核对 `userData`，再移除该目录；音乐文件仍在用户原始音乐目录。
4. 在支持公开域名直连的网络上同步正式索引，下载和升级两个曲库与两个音源。分别用洛雪、澜音点播同一曲库结果并拖动。记录实际域名、响应状态、Range、拖动结果及各成品摘要。正式索引需要已发布的版本化 `.nmp`、对应 SHA-256 和构建时内置的正式 Ed25519 公钥。

## 从迁移前快照恢复

先完全退出应用，复制 `userData/desktop` 到安全位置，连同存在的 `library.sqlite-wal`、`library.sqlite-shm`、插件和音源文件归档。若有 `library.sqlite.before-v1.sqlite`，先在临时资料目录用该快照复验歌单和收藏。确认可读后，将故障库、WAL 和 SHM 一起移到归档目录，把快照复制为新的 `library.sqlite`，再启动能读取该库版本的桌面包。迁移前快照保存迁移发生时的状态，后续写入可从归档库另行恢复。

## 资料库与一起听（2026 年 12 月 9 日）

模块 B 完成后，`pnpm typecheck`、`pnpm test`（96 项）和 `pnpm test:host`（72 项）全部通过，随后开始模块 A。两阶段合并后，`pnpm typecheck`、`pnpm test`（106 项）、`pnpm test:host`（78 项）和 `pnpm build:desktop` 均通过。

真实 Go API 使用临时 SQLite。桌面 `TogetherService` 与移动端 Flutter `RoomSession` 通过同一服务完成访问码入房、点歌审批、带中文和标点的曲目 ID 往返、播放和拖动进度、双向聊天、移交房主和离房。这次联调运行了移动端协议代码，音频输出与手机界面由下列真机流程复验。

### 变更文件

- 模块 B 的主进程变更涉及 `src/main/library/libraryService.ts`、`src/main/library/localFiles.ts`、`src/main/library/playlistCover.ts`、`src/main/windows/appResources.ts`、`src/main/playback/playbackCoordinator.ts`、`src/main/storage/storageManagerService.ts`、`src/main/storage/cacheService.ts`、`src/main/storage/downloadService.ts`。
- 模块 B 的界面变更涉及 `src/renderer/pages/PlaylistDetailPage.tsx`、`src/renderer/pages/LocalLibraryPage.tsx`、`src/renderer/pages/SearchPage.tsx`、`src/renderer/components/TrackList.tsx`、`src/renderer/components/LibraryDialogs.tsx`、`src/renderer/components/ModalShell.tsx`、`src/renderer/components/ContextMenu.tsx`、`src/renderer/state/UIContext.tsx`、`src/renderer/state/useTrackActions.ts`、`src/renderer/styles/app-overrides.css`、`src/shared/playlistArtwork.ts`。
- 模块 A 在 `src/main/together/` 下新增 `togetherService.ts`、`roomProtocol.ts`、`roomSocket.ts`、`ws.d.ts`，并更新 `src/main/cloud/cloudApi.ts`、`src/main/cloud/cloudEntities.ts`、`src/main/cloud/cloudSyncService.ts`、`src/main/plugin/network.ts`、`src/main/playback/playbackCoordinator.ts`、`src/main/runtime/defaultSnapshot.ts`、`package.json`、`pnpm-lock.yaml`。
- 模块 A 的界面变更涉及 `src/renderer/App.tsx`、`src/renderer/main.tsx`、`src/renderer/pages/TogetherPage.tsx`、`src/renderer/client/useTogether.tsx`、`src/renderer/components/Sidebar.tsx`、`src/renderer/components/ContextMenu.tsx`、`src/renderer/state/NavigationContext.tsx`、`src/renderer/styles/together.css`。
- IPC 与共享契约更新了 `src/main/desktopHost.ts`、`src/main/commands/commandRegistry.ts`、`src/main/contracts/ipc.ts`、`src/shared/dto.ts`、`src/shared/client.ts`、`src/shared/together.ts`、`src/renderer/client/PreloadDesktopClient.ts`、`src/renderer/client/MemoryDesktopClient.ts`。
- 测试变更涉及 `src/main/__tests__/ipc.test.ts`、`src/main/__tests__/libraryEditing.test.ts`、`src/main/__tests__/togetherService.test.ts`、`src/renderer/__tests__/LibraryEditing.test.tsx`、`src/renderer/__tests__/TogetherPage.test.tsx`。

### 真机联调

1. 使用已部署的测试 Go 后端，或在 `NoraMusic/backend` 用 `go run ./cmd/api` 启动测试库。局域网测试可将 `LISTEN_ADDR` 设为 `0.0.0.0:8090`，`PUBLIC_BASE_URL` 设为两台设备都能访问的局域网地址，并使用 `NORA_DEPLOY_MODE=lan`、`ALLOW_LAN_HTTP=true`、独立的 `DATABASE_PATH` 和测试邀请码。通过反代部署时确保 WebSocket 升级可用。
2. 桌面运行 `pnpm start:desktop`，桌面和手机配置同一服务器，用不同账号登录。两端各启用能播放同一首远程歌曲的音源。桌面创建需访问码的审批房间并复制房间号。手机先用错误访问码验证拒绝，再用正确访问码加入。
3. 手机点歌，桌面审批并确认双方队列更新。桌面通过房间页和主播控条分别播放、暂停、拖动进度、切下一首。确认手机同步，且普通成员无法操作房主专用播控。交换聊天消息并尝试移交房主。
4. 保持一个客户端在线，短暂断开另一个客户端后恢复网络。核对状态回到「已连接」，成员和队列正确，聊天或队列操作未重复。切换或停用音源，确认房间聊天仍可用，恢复可用音源后继续收听。离房或退出云账号后重新打开大厅，核对最近记录可填入房间号并重新要求访问码。
