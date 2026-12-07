# NoraMusic 桌面端开发与验收记录

2026 年 12 月 7 日 · Windows x64（构建号 `26300`） · Electron 45.6.1 · Node.js 26.14.0（构建环境）

| 计划编号 | 当前证据 | 待验收 |
| --- | --- | --- |
| E01、E02 | Windows x64 NSIS 构建成功。提取包内程序，打开 React 窗口，通过生产入口恢复 SQLite 并执行 QuickJS 查询。TypeScript 类型检查通过。 | macOS arm64 构建、启动、系统媒体键。 |
| L01、A01 | Windows Electron 通过 MP3、AAC/M4A、FLAC、WAV 实际出声，中文目录、去重、文件重定位、收藏、歌单、队列、歌词及位置重启恢复。Windows 包验证了旧库迁移及备份读取，宿主测试验证了失败回滚。 | 干净设备上的格式矩阵、长时与性能复验。 |
| P01、P02 | 使用 `NoraMusic-Plugins` 构建签名 `.nmp`。TypeScript SDK 示例编译后以签名包导入，宿主可搜索、获取推荐和歌单详情。已有测试覆盖商店和本地安装、授权、撤权、下载失败、摘要及签名不符、候选迁移失败、更新新增权限、版本与 KV 回退。不同发布者的同 ID 包不会进入更新。候选 `setup` 超时后对应的 `NoraMusic plugin runner` 进程退出，已安装版持续可检索。两个曲库的首版和升级成品均通过发布校验，桌面用内置公钥验签、升级、回退并从缓存恢复。 | 使用正式签名和索引验证公网发布。 |
| P03 | 两个曲库完成搜索、分页、发现与歌单。慢来源超时，快来源先返回，失败来源可单独重试。无权请求和超过 512 KiB 的响应只影响相应来源。更换查询和筛选会取消旧来源，旧查询不会发布完成事件。同平台同 ID 的曲目归并来源与音质，跨曲库共享收藏，切换筛选后仍可按已知音质播放。封面撤权后退回占位图。 | macOS 复验两曲库搜索和播放。 |
| X01、X02 | LX 文件及 URL 导入、授权、带请求头的 Range 出声和拖动、切换和停用通过。切换时取消旧音源正在发送的解析请求，当前曲目从新音源继续播放。解析到待授权域时记录授权请求。上游返回 HTTP 403 后重新解址并恢复播放。 | 公网音源实播；若首发范围包含第三方 LX，补齐实际样本兼容矩阵。 |
| S01 | 播放状态与窗口切换、桌面歌词锁定和解锁通过宿主联调。当前 Windows 向导包关闭到托盘后，系统媒体会话的暂停、播放、下一首命令作用于同一队列。 | Windows/macOS 物理媒体键、跨屏和歌词窗交互。 |
| Q01、R01 | 23 项宿主测试、3 项插件工具测试通过。从当前 Windows 向导包提取 NSIS 载荷并启动。强退前写入歌单，重启从 SQLite WAL 恢复歌单、收藏、插件版本和已激活 LX。另用临时安装标识完成 Windows 每用户安装、升级、卸载和重装。 | 使用正式应用标识在干净设备完成安装生命周期，运行 macOS arm64 DMG，验证两平台签名和 macOS 公证。 |

上一次 Windows 安装验收时，前端 121 个文件的路径和 SHA-256 与基线一致。随后工作区已有新的前端样式和品牌资源，本次官方源联调按当时的工作区构建进行。

前一份迁移候选为 `out/host-migration-20261207/NoraMusic Setup 0.1.0.exe`，SHA-256 为 `602dbf0ec7fdb19e21eba96f3b89a392ff8c8e9cb0f5e27caa51676cf2519d2a`。当前工作区重新构建的向导包为 `out/host-assisted-20261207/NoraMusic-Setup-0.1.0-x64.exe`，SHA-256 为 `6fc6c6f15db5ae19cdde8d42a553fe1dce7feb9f35565db61c2a0f9432d2a58`，状态为未签名。两次验收均使用独立临时资料目录和从 NSIS 提取的程序。提取时先解出安装器内的 `app-64.7z`，再解出并启动 `NoraMusic.exe`。

Windows 安装生命周期另用同一份桌面构建生成两个测试安装器，共用一个专门供本次测试使用的应用标识、产品名、菜单名和快捷方式名。`0.1.0` 首次启动时资料库为空。升级到 `0.1.1` 后，本地资料库、收藏、歌单、已安装曲库及当前 LX 均可读取，曲库可搜索，本地曲目可播放。标准卸载移除程序和注册表记录，重装后同一资料库可继续播放。带 `--delete-app-data` 的显式清理移除测试资料，原始音频仍在音乐目录。回归结束后确认没有测试资料目录、临时提取目录或 NoraMusic 进程残留。[Windows 安装生命周期脚本](../scripts/smoke-win-installer.mjs)

插件联调使用合成音频和可控的网络响应。2026 年 12 月 7 日，公网索引、LX 脚本和样本音频的只读 HTTP 检查均返回 404。正式网络代理也未能取得可用的公开地址，本机 DNS 此前返回 `198.18.0.0/15` 保留地址。公网传输和官方源实播待验收。

Windows Electron 复现了失败迁移留下 `.nmp` 的问题。调整后，迁移失败、`setup` 超时和保留数据后的重装失败均未在 `plugins/artifacts` 留下候选包。测试在临时 SQLite 库中触发提交失败，确认宿主清掉已写入的候选包、保留当前版本，故障解除后可以再次更新并读到卸载前的私有数据。重启会清理测试注入的遗留包，仍可回退到上一版并恢复对应数据。类型检查、23 项宿主测试、普通冒烟及官方源预览均通过。[插件回归测试](../scripts/smoke-plugins.ts)

Windows Electron 冒烟模拟休眠和唤醒通知。在线播放会暂停，进行中的 LX 解址会取消。唤醒后保留所选音源和播放位置，继续播放会重新请求音频并实际出声。另通过 Electron 让隐藏音频进程崩溃，验证主窗仍可操作、曲目和队列保留，继续播放时新音频进程能从原位置出声。物理设备的休眠与唤醒待实测。[桌面冒烟测试](../scripts/smoke-desktop.ts) · [LX 回归测试](../scripts/smoke-plugins.ts)

在本机 Ryzen 7 8845HS、系统报告约 31 GiB 物理内存、2560 × 1440、150% 缩放的环境中，使用上述 Windows 包和含 3,000 首本地 WAV、两个启用曲库的临时资料库测量。10 次新进程启动到主窗挂载并成功返回初始快照，p95 为 **725 ms**。20 次本地选曲到音频引擎确认播放的 p95 为 **29 ms**。测量保留操作系统文件缓存。最低支持设备和 macOS 尚未测量。

Windows Electron 宿主完成 30 分钟稳定性运行，共 109 轮本地与在线切歌、歌词窗锁定与解锁、曲库启停及 LX 激活与停用。每轮结束时插件进程不超过两个，媒体句柄和待完成的解址均归零，宿主事件订阅数维持 10。

在插件仓库运行 `npm ci --ignore-scripts` 安装 TypeScript 示例的编译依赖。在桌面仓库运行 `pnpm test:host` 和 `pnpm build:desktop`，然后用 `node scripts/smoke-desktop.mjs` 验证宿主。`--ffmpeg ffmpeg` 额外生成并验证 MP3、AAC/M4A、FLAC。`--packaged <绝对可执行文件路径>` 额外验证打包入口。Windows x64 可加 `--windows-installer` 复跑完整安装生命周期，可与 `--packaged` 一起使用。Windows 交互桌面还可用 `--packaged <路径> --windows-media` 验证托盘中的系统媒体会话。`--live-https` 在功能验证结束后启动公网 Range 探针。单独用 `--packaged <路径> --performance` 复测启动和切歌，或用 `--soak-minutes 30` 测宿主长时运行。`NORA_PLUGINS_ROOT` 可指定插件仓库位置，默认使用同级的 `NoraMusic-Plugins`。

工作流在两平台运行官方源预览，检查 Windows NSIS 双层解包和安装生命周期，以及 macOS arm64 DMG 校验、挂载、复制和启动。YAML 结构及两端脚本语法已检查。Windows 安装命令在本机使用上述候选包和 `public_range=false` 运行通过。GitHub Actions 和 macOS 实机结果待取得。需要验证公网传输时可启用 `public_range`，该探针验证 HTTPS Range 响应，正式商店从安装到播放按下文验收。[Desktop verification](../.github/workflows/desktop-verification.yml)

工作流接受 `NoraMusic-Plugins` 的提交或标签。2026 年 12 月 7 日只读复查时，插件远端未返回 `HEAD`，GitHub 对配置的桌面远端返回 `Repository not found`。使用可访问的桌面远端，将含工作流的提交放到默认分支，并提供插件仓库的提交或标签后可触发。若插件仓库为私有仓库，可配置 `NORAMUSIC_PLUGINS_READ_TOKEN` 以只读方式拉取样本。工作流上传两平台的测试安装包。

## 官方插件源

在桌面仓库执行 `pnpm build:desktop` 后运行 `node scripts/smoke-desktop.mjs --official-store-preview`。该测试已在 Windows 运行通过。`NoraMusic-Plugins` 用临时 Ed25519 密钥为离线、在线曲库生成首版和升级包，用发布校验工具核对包与索引、验证桌面公钥和检查版本历史。桌面用固定官方索引地址及内置的临时公钥，验证首次启动自动同步、下载验签、明确授权、两份包升级及回退、URL 导入 LX、两个曲库出声和拖动，以及重启后的索引和授权恢复。

公开发布两个样本包、索引、示例曲库数据和媒体后，执行 `node scripts/smoke-desktop.mjs --live-official-store <正式发布者公钥记录文件>`。命令使用桌面构建同样的公钥格式和正式 HTTPS 网络代理，核对两份 `.nmp` 下载、LX URL 导入、双曲库播放、上游 HTTP 206 和拖动，并输出版本、包和脚本的 SHA-256。正式升级验收应在实际安装包中先装已有版本，随后发布新版本，再同步、更新和回退。[官方源冒烟测试](../scripts/smoke-official-store.ts) · [插件发布步骤](../../NoraMusic-Plugins/README.md#签名及归档)

## 干净设备与发布验收

1. 在 Windows 11 x64 与 Apple Silicon macOS 的干净系统记录版本、架构、安装包 SHA-256 和签名状态。Windows 使用 Authenticode 验证签名。macOS 用 `codesign --verify --deep --strict` 验证应用签名，用 `xcrun stapler validate` 验证分发载体的公证票据。
2. 安装首个候选后导入样本、建立歌单和收藏、启用签名曲库并激活 LX。记录曲目、歌单及插件 ID。覆盖安装第二个候选并核对相同数据和播放恢复。复测实体媒体键、窗口跨屏及桌面歌词交互。
3. 卸载后核对安装文件和用户资料。当前 Windows 采用每用户单击安装，标准卸载保留用户资料。macOS 从「应用程序」移除 `.app` 后，用户资料仍在独立目录。需要清空时，先退出应用，归档并核对 `userData`，再移除该目录；音乐文件仍在用户原始音乐目录。
4. 在支持公开域名直连的网络上同步正式索引、下载和升级两份签名包。导入首发 LX，从曲库搜索结果点击播放并拖动。记录实际域名、响应状态、Range 和拖动结果，以及每个首发脚本的摘要。正式索引需要已发布的版本化 `.nmp`、对应 SHA-256 和构建时内置的正式 Ed25519 公钥。

## 从迁移前快照恢复

先完全退出应用，复制 `userData/desktop` 到安全位置，连同存在的 `library.sqlite-wal`、`library.sqlite-shm`、插件和音源文件归档。若有 `library.sqlite.before-v1.sqlite`，先在临时资料目录用该快照复验歌单和收藏。确认可读后，将故障库、WAL 和 SHM 一起移到归档目录，把快照复制为新的 `library.sqlite`，再启动能读取该库版本的桌面包。迁移前快照保存迁移发生时的状态，后续写入可从归档库另行恢复。
