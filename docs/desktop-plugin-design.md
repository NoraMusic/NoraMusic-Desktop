# NoraMusic 桌面端插件宿主与 SDK 设计

接口草案 · 2026 年 12 月 8 日修订 · Nora Plugin API v1

首版用 `.nmp` 曲库插件提供搜索、发现和歌单，用 `.nmp` 音乐源插件解址。开发一份纯 JS/TS 插件包即可在 Windows 和 macOS 使用。可以启用多个曲库和音乐源，播放时最多选用一个音乐源。

[桌面端详细设计](desktop-technical-design.md) · [开发计划](desktop-development-plan.md) · [产品需求](../../NoraMusic/docs/noramusic-desktop-requirements.md)

插件仓库维护插件源码、SDK 类型、LX 样本、打包签名工具和 `registry.json`。桌面仓库维护宿主及回归测试。构建从 `NORA_OFFICIAL_PUBLISHERS_FILE` 读取 Ed25519 发布者公钥记录。配置公钥后，宿主同步 `NoraMusic/NoraMusic-Plugins` 的 `main/registry.json`，优先展示匹配内置公钥的官方条目，安装和升级时再验签。没有配置公钥时，商店仍显示官方仓库入口和暂不可用的原因。旧仓库地址沿用同一商店 ID，缓存保留至新地址同步成功。[NoraMusic-Plugins](../../NoraMusic-Plugins/README.md)

## 1. CeruMusic 对照

基于本地 CeruMusic `991dccd`（2026 年 12 月 6 日）工作树。该快照的桌面包引用 Ceru v3 `core`、`issuer`、`sdk` 3.1.0，同时保留 v2 别名。[依赖声明](../../CeruMusic/package.json#L52) · [v3 宿主说明](../../CeruMusic/src/main/services/plugin/v3/README.md)

| 参考点 | CeruMusic 实现 | Nora v1 设计 |
| --- | --- | --- |
| 协议分流 | `runtimes.ts` 先静态识别，再按 v2/v3 调对应 Core。注释头脚本另走兼容路径。[源码](../../CeruMusic/src/main/services/plugin/runtimes.ts#L8) | 静态校验 `.nmp` 清单，根据曲库、LX 或 Ceru v3 解址协议启动受限 runner。 |
| 运行及通信 | v3 将 worker 与宿主契约分发相连。视图会话和各项能力单独接入。[源码](../../CeruMusic/src/main/services/plugin/v3/V3PluginHost.ts#L227) | Electron `utilityProcess` 运行受限 QuickJS 客户环境。RPC 按能力分发。插件中心用宿主中立 DTO 呈现。 |
| 授权 | 把权限 key、能力名及规范化 scope 组成指纹，每次调用检查当前授权。[源码](../../CeruMusic/src/main/services/plugin/shared/permissions.ts#L21) | 授权账本绑定插件、发布者、权限和规范化作用域。新增范围重新确认，撤权时取消请求及相关媒体流。 |
| 曲库注册与生命周期 | 按归属路由 Provider，安装、启停、运行状态独立。更新先验证候选，失败时恢复旧文件或权限。[路由](../../CeruMusic/src/main/services/plugin/musicRegistry.ts) · [安装和更新](../../CeruMusic/src/main/services/plugin/index.ts#L381) · [启停](../../CeruMusic/src/main/services/plugin/index.ts#L570) | 按已启用实例建立可撤销的曲库注册。文件存放在不可变版本目录，SQLite 一次提交活跃版本，保留上一版和 KV 快照。 |
| 商店 | 刷新后按 ID、API 版本和摘要定位条目，下载后校验 SHA-256。[源码](../../CeruMusic/src/main/services/plugin/market.ts#L287) | 每个商店源保存最后有效索引。安装时固定条目及摘要，再校验 Nora 签名和发布者身份。 |
| 媒体 | 宿主保管播放请求头，另有临时媒体令牌和 Range 管道。[请求头](../../CeruMusic/src/main/services/plugin/playbackRequests.ts#L34) · [媒体令牌](../../CeruMusic/src/main/services/plugin/media/mediaProtocol.ts#L158) | `MediaBroker` 统一管理本地文件和上游流。请求头绑定来源、授权、目标及 `playId`，只向可信音频页提供临时句柄。 |
| 回归 | 用真实 worker 验证恢复、坏包、升级失败、撤权及媒体释放。[测试](../../CeruMusic/src/main/services/plugin/__tests__/upgrade.test.ts#L309) | 切换、回退、超时、重启及撤权在独立用户目录中验证，并用两个正式安装包跑冒烟测试。 |

Nora 自建宿主、SDK 和 React 管理页。首版能力包括曲库数据、解址、受控 HTTPS 与曲库私有 KV。完整的 CeruMusic v3 UI、Hook、Node 模式、原生模块和监听服务另行评估。澜音插件的解址实现对照 CeruMusic v3 的作者示例。[音源接口](../../CeruMusic/docs/guide/plugins/v3/provider.md) · [参考项目许可证](../../CeruMusic/LICENSE)

| 文件协议 | 首版行为 |
| --- | --- |
| Nora `.nmp` | ZIP 封装。支持商店、本地文件和拖入。`catalog` 负责曲库，`source` 负责解址。 |
| LX `.js` | 已启用洛雪时可通过文件、拖入及 HTTPS URL 导入。脚本首次请求某个接口域名时需授权，播放器直接读取公开 HTTPS 音频。 |
| Ceru v3 解址逻辑 | `.nmp` 封装后接入 `music.resolve@1`。直接安装第三方 Ceru 文件仍为后续兼容工作。 |

## 2. `.nmp` 文件、清单和商店

包的根目录包含 `manifest.json` 及清单指定的一个 JS 入口，可附带 `icon.png`、`README.md` 及声明的静态资源。签名包根目录另含 `signature.json`。SDK 构建产物打为一个可由引导程序调用的 JS bundle。`entry` 仅允许包内相对路径，本地包和商店包走同一静态校验。

```json
{
  "formatVersion": 1,
  "apiVersion": 1,
  "id": "org.example.demo-catalog",
  "publisherId": "org.example",
  "name": "示例曲库",
  "version": "1.0.0",
  "minAppVersion": "0.1.4",
  "kind": "catalog",
  "entry": "dist/index.js",
  "storageSchemaVersion": 1,
  "providers": [{
    "key": "demo",
    "platforms": ["org.example.demo"],
    "methods": ["search", "home", "getPlaylist"]
  }],
  "permissions": [{
    "key": "catalog-http",
    "name": "net.https",
    "required": true,
    "origins": ["https://catalog.example.org"],
    "reason": "搜索曲目并读取歌单"
  }]
}
```

- `formatVersion` 管包的解析，`apiVersion` 管 SDK/宿主契约，`version` 按 SemVer 管插件发布，`storageSchemaVersion` 管用户 KV。`minAppVersion` 用于宿主版本门槛。插件 ID 使用发布者命名空间，发布者名称用于展示，身份依据可验证的公钥。未知的 API、类型、权限和必需能力返回兼容错误。更新只选更高的稳定版本，同版本同摘要是幂等操作，同版本换摘要返回冲突。降低版本走回退流程。
- 预检先识别协议并限制下载体积、ZIP 条目及解压后大小，再校验包内文件。初始预算为成品 10 MiB、展开 32 MiB、256 条、JS 入口 4 MiB。校验相对路径，拒绝链接、重复条目和目标平台不安全的文件名。安装包预检只读取数据。
- `signature.json` 记录 `alg=Ed25519`、`keyId` 和 Base64 签名。签名输入为对象 `{ purpose: 'noramusic-nmp-v1', files }` 经 RFC 8785 规范化后的 UTF-8 字节。`files` 由 `{ path, sizeBytes, sha256 }` 构成，路径用 `/` 分隔并按 UTF-8 字节序排列。文件表覆盖除 `signature.json` 外所有包内文件，包含清单。验签时从包重新生成文件表。`keyId` 为 DER SPKI 公钥的 SHA-256 小写十六进制，可信公钥表由应用内置或由用户核对指纹后单独建立。[RFC 8785](https://www.rfc-editor.org/rfc/rfc8785.html) · [RFC 8032](https://www.rfc-editor.org/rfc/rfc8032.html)
- 商店 `registry.json` v1 包含 `schemaVersion`、公开名称、`updatedAt` 和 `entries[]`。条目至少含 `id / publisherId / keyId / version / apiVersion / minAppVersion / url / sizeBytes / sha256`。条目可以附带简介、类别等展示数据。宿主对照下载前选中的条目、ZIP 摘要、签名、清单 ID 和发布者。官方源固定于应用配置。社区源输入 HTTPS 索引地址，GitHub 仓库短链接按约定指向该库 `main` 分支根目录的 `registry.json`，其他分支可填写实际索引地址。
- 保存每个商店源的 ETag 与上次有效索引，单源刷新失败时显示旧内容及最后同步时间。用 `sourceId + id + version + sha256` 固定候选。同 ID 出现不同发布者时显示冲突，升级仅采用当前发布者的条目。删除商店源只影响发现和升级来源，已安装包仍按本机授权运行。
- 本地签名包沿用验签流程，签名有误时预检失败。本地允许用户主动导入未签名包并在启用时确认，界面展示本地来源和摘要。未签名包使用 `local:<artifactSha256>` 作为授权身份，每次换包都重新确认。已签名包保留专属发布者身份。未知的签名公钥需要先进入信任设置。V1 使用固定发布者密钥，换密钥的迁移另行设计。

## 3. SDK 与曲库契约

作者用 `definePlugin({ setup, migrate? })` 导出入口。`setup` 可读取插件数据、注册声明过的 Provider，在无网络、只读的模式下运行。运行期的 Provider 调用可以提交私有 KV 写入。`migrate` 接收 `fromSchemaVersion`、`toSchemaVersion` 和可写的暂存 KV。首次初始化可在版本为 `0` 的空存储上执行迁移。宿主用同一份版本化 schema 校验输入和返回结构。

```ts
interface Page<T> {
  items: T[]
  nextCursor: string | null
}

interface CatalogProvider {
  search(input: {
    query: string
    cursor: string | null
    limit: number
  }, call: CallContext): Promise<Page<CatalogTrack>>

  home?(input: {
    pageId: string
    selection?: string
    cursor: string | null
    limit: number
  }, call: CallContext): Promise<HomePage>

  discover?(input: {
    section: 'recommend' | 'ranks' | 'playlists'
    cursor: string | null
    limit: number
  }, call: CallContext): Promise<Page<DiscoverItem>>

  getPlaylist?(input: {
    playlistId: string
    cursor: string | null
    limit: number
  }, call: CallContext): Promise<PlaylistPage>
}

interface PluginContext {
  catalog: { register(providerKey: string, provider: CatalogProvider): void }
  net: { request(permissionKey: string, input: HttpsRequest): Promise<HttpsResponse> }
  kv: {
    get(key: string): Promise<JsonValue | undefined>
    set(key: string, value: JsonValue): Promise<void>
    delete(key: string): Promise<void>
  }
  log: { info(message: string): void; warn(message: string): void }
}
```

| DTO | v1 约束 |
| --- | --- |
| `CatalogTrack` | `platform / trackId / title / artists[] / album? / durationMs? / qualities[] / artworkUrl? / lyricText? / sourceBindings?`。平台须在声明内。`sourceBindings` 通过已登记的平台字段校验。 |
| `HomePage` | 由插件返回有序 `nodes`、可选标题和 `nextCursor`。节点支持区块、布局、文字、封面、媒体卡片、按钮、选项和按需加载的 `feed`。 |
| `DiscoverItem` / `PlaylistPage` | 发现项为可点播曲目或 `{ playlistId, title, artworkUrl? }`。详情含歌单公开元数据和分页歌曲。同一 Provider 内的歌单 ID 稳定。 |
| `CallContext` | 提供 `requestId`、剩余时间及可观察的取消信号。host RPC 自动关联当前执行的调用，调用结束后停止其定时任务。 |
| `HttpsRequest` / `HttpsResponse` | `GET` 或 `POST`，受控请求头及文本/JSON/限长二进制编码。返回状态、允许的响应头及受限正文，不暴露套接字和 Cookie 容器。 |

Host 校验查询长度、文本字段、Unicode、数值与列表大小。`search` 默认 30 条、上限 50 条，游标上限 2 KiB。Provider、方法和平台在 `setup` 完成前后分别核对，重复或未声明的注册失败。宿主将返回数据投影成可渲染 DTO，并对远程封面单独应用网络策略。插件详情仅显示公开标识、版本、已授能力、安装来源和脱敏错误。

桌面端 0.1.4 起从已启用的各个 Provider 独立加载 `home` 页面。插件决定布局、栏目顺序、子页和分类。`feed` 进入视野后独立请求页面数据。`openPage` 将插件提供的页面 ID 和选项值写入导航历史，作用域限于原 Provider。歌曲和歌单动作复用宿主播放及详情导航能力。旧版 `discover` 的推荐、榜单和歌单接口仍可使用；声明了 `home` 的插件可只使用新接口。

宿主以通用组件渲染声明式节点，每页最多处理 120 个节点，布局深度上限为 8。主页与歌单详情按 Provider 实例、页面参数及游标缓存两分钟，同一请求合并，停用或更新时释放对应实例的缓存。在线歌单详情首屏最多请求 50 首，游标由插件生成。封面按需通过应用协议读取，合格图片保存在磁盘上，30 天内可跨重启复用，受 128 MiB 和 4096 条目上限约束。缓存读取仍检查来源授权。

## 4. 运行进程、RPC 与权限

```mermaid
sequenceDiagram
    participant UI as React
    participant App as Main / CatalogService
    participant Host as PluginHostSupervisor
    participant JS as 受限 QuickJS 实例
    participant IO as NetworkBroker
    UI->>App: catalog.search(query, scope, requestId)
    App->>Host: 对已启用 Provider 发起限时调用
    Host->>JS: invoke(apiVersion, generation, callId, input)
    JS->>Host: hostCall(parentCallId, net.request, args)
    Host->>IO: 查当前授权与目的地后发请求
    IO-->>JS: 经过 Host 投影的状态和正文
    JS-->>Host: result / error
    Host-->>App: 校验结构、归属与代次
    App-->>UI: 分曲库状态和结果
```

可信 runner 是应用内打包的 Node 入口，通过可终止的 `utilityProcess` 加载 QuickJS WASM。每个运行实例一进程，同一实例一次执行一个调用。Node 入口持有消息端口，插件脚本只在无 Node API 的 QuickJS 上下文中执行。进程负责故障隔离与回收，脚本的文件和网络能力由 QuickJS 引导及宿主 RPC 限定。runner 使用最小的环境变量。验证候选时用受限模式，新实例的 Provider 和数据在提交前保持暂存。QuickJS 提供执行中断、堆及栈限制，宿主额外负责墙钟限时、IPC 消息体积、并发和进程回收。[Electron utilityProcess](https://www.electronjs.org/docs/latest/api/utility-process) · [QuickJS Emscripten](https://github.com/justjake/quickjs-emscripten)

runner 将异步宿主结果转换为 guest Promise。宿主 RPC 或定时任务返回时，检查当前调用，结算 Promise，再在剩余预算内推进 QuickJS 待执行任务。脚本的同步执行和异步等待共用宿主给定的截止时间。完成或取消后释放 guest 句柄和回调，无法回收时结束该实例。空闲回收后，下一次调用重新执行 `setup`，新实例只获得当前已提交的授权和 KV。

| 消息 | 内容与校验 |
| --- | --- |
| `load` / `ready` | 有 `wireVersion / sessionId / generation`。宿主绑定已校验成品和归属。`ready` 只包含经校验的公开注册项或 LX 握手能力。 |
| `invoke` / `result` / `error` | 有 `generation / callId / method` 及校验过的载荷。调用带时限和父任务。响应只完成对应调用一次。 |
| `hostCall` / `hostResult` | 用独立 `rpcId` 加 `parentCallId`。可信宿主从连接会话确定插件及发布者，检查调用还在运行，并检查当前权限和限额。 |
| `cancel` / `shutdown` | 先取消关联 HTTP、计时器和候选结果，要求 runner 释放调用。未在宽限期确认即终止该进程。关闭连接按同样规则清理。 |

启用握手限时 5 秒，搜索和发现单曲库限时 4.5 秒。单次在线播放解址限时 12 秒，首次尝试和降质共用。迁移限时 3 秒。guest 堆 32 MiB、栈 512 KiB、单条 RPC 1 MiB、KV 每插件 2 MiB。每个插件运行实例同时处理最多 2 个关联 HTTP 请求，共用宿主的 8 个连接额度。曲库和 `.nmp` 音源共用最多 4 个常用进程。旧 LX 附加脚本使用独立进程。手动测试使用一个临时实例，结束后回收。注册状态与进程存活分开，回收空闲实例后可按需重新启动。

`GrantStore` 按 `pluginId / publisherPrincipal / permissionKey / capability / normalizedScope` 保存允许、拒绝和撤销记录。使用 HTTPS 规范化 origin 精确匹配。`.nmp` 插件请求和媒体读取使用清单权限。导入的 LX 脚本通过 `lx.request` 发出的请求及其跳转需匹配脚本已授权的接口域名。对于脚本返回的音频地址，宿主允许跨公开 HTTPS 域读取和跳转，并检查音源仍可用。`NetworkBroker` 将连接目标绑定到验证过的 DNS 地址，按原始域名验证证书，并限制重定向次数、请求头、并发、时限和正文大小。插件网络、包下载、封面及媒体流分别应用对应的网络策略。包下载和媒体流支持流式读，跨域重定向会移除认证请求头。账户、私网服务和自定义代理由以后独立的能力接入。

撤权先更新权限代次并取消关联请求。撤销必需权限时注销 Provider 并终止实例，撤销可选权限时后续调用返回 `PLUGIN_PERMISSION_REQUIRED`，已有公开列表仍可由宿主展示。重授权从主窗口中用户发起的操作进入。

## 5. 安装、启用、更新与回退

每个插件的管理动作串行执行。`desiredEnabled` 记录用户选择，`state` 区分 `installedDisabled / starting / ready / stopping / faulted / invalid`。安装确认对应期限内的 `operationId` 和已校验摘要。失败结果包含可重试提示和脱敏 `traceId`。

| 操作 | 确切顺序 |
| --- | --- |
| 新安装 | 商店下载或本地暂存并完成静态校验。用户确认后，如果保留的私有数据属于同一插件身份且需要升级，先在候选实例中迁移。验证通过后写入成品，在 SQLite 中提交安装记录和私有数据，默认停用。迁移失败时保留卸载时的数据，供后续重试。 |
| 启用与恢复 | 首次按需确认授权。以当前版本和权限代次启动 runner，校验 `ready` 后才加入曲库。重启恢复已启用意愿，重新核对成品和授权。坏包继续显示，用户可重新安装正确版本。 |
| 停用 | 写入停用意愿并下架对应 Provider，递增实例代次，取消在途调用，释放进程与资源。库存文件、收藏和插件 KV 保留。 |
| 更新 | 校验新包、比较权限指纹并取得新增授权。暂停旧版本的 KV 写入，等待已受理写入完成并复制快照。旧版本仍可处理读取。候选在隔离进程中完成无网络迁移、`setup` 握手和 Provider 校验，通过后才写入成品缓存。 |
| 提交 | 同一个 SQLite 事务写新版本指针、授权、已迁移 KV 和上一可用版本，保留原 `desiredEnabled`。提交成功后替换 Provider，终止旧实例。候选验证失败会恢复旧实例写入。成品已写入但事务失败时，确认 SQLite 没有引用才删除该成品。 |
| 回退 | 重新校验上一可用包、签名及授权。用该版本的 KV 快照准备实例，成功后按同样的提交边界切换。确认界面说明回退会还原插件自己的数据版本。播放器收藏和歌单独立存储。 |
| 卸载 | 先下架、取消请求、释放运行实例，再删除安装记录、授权和版本文件。按明确的用户选择保留或清理插件私有数据。资料库、收藏、歌单和最近播放仍可展示曲目快照。 |

版本文件按内容摘要保存为 `plugins/artifacts/<sha256>.nmp`。SQLite 的 `plugin` 文档保存当前和上一版本、启用状态及授权，每一版本的私有数据单独保存在 `pluginKV`。启动时按数据库引用重新验签并恢复，随后清理成品目录中没有任何当前或回退版本引用的摘要文件。无效版本会标记错误，可重新选择原包修复或回退。批量更新逐项执行并返回结果。

## 6. 音乐源插件和协议

`kind: 'source'` 的清单声明 `source.protocol`。播放解址包还声明平台、音质及必需的媒体权限。洛雪导入包使用 `source.mode: 'import'`。曲库与音源共用商店和签名校验。音源包使用 `storageSchemaVersion: 0`。

| 官方插件 | 合约 | 授权和结果 |
| --- | --- | --- |
| 洛雪音源 `com.noramusic.source.luoxue` | 1.1.0 起使用 `protocol: 'lx', mode: 'import'`。宿主开启用户脚本导入及管理。 | 插件本身没有解址器和网络权限。启用时没有脚本入口需要执行。用户脚本通过 LX 2.0.0 的 `musicUrl` 解址。 |
| 澜音音源 `com.noramusic.source.ceru` | `source.protocol: ceru-v3`。入口包含 `exports.manifest` 和 `exports.activate`。`ctx.providers.register` 注册外层清单 `source.providerId` 对应的 `tracks.resolve(ref, quality, operation)`。`ref.id` 是平台曲目 ID，`ref.data.platform` 是平台。 | 只支持解址所需的 `plugin / config.get / providers.register / playback.failure / http.request / log`。`http.request` 只在解址期间使用声明的权限，支持文本和 JSON。成功返回 `{ ok: true, url, headers?, expiresAt?, quality? }`。 |

安装后由用户授权并启用。选用时校验音源已启用、握手可用，成功后写入 `activeSourceId` 并递增 `sourceEpoch`。候选握手失败时保留已选源。正在执行的解址随切源取消。禁用、撤权或卸载会撤销对应源的媒体句柄。当前音源成功换版或回退时保留选择并重新解析。移除无关源不会重新发起正在执行的解址。

宿主以 `platform + trackId` 找曲目，取曲目、所选音质和音源能力的交集。校验结果的 HTTPS 地址、请求头、音质和有效期，再交给媒体代理。每次请求和重定向复查媒体授权。解析结果按 `trackKey + quality + 摘要 + sourceEpoch` 缓存在内存中。音源测试使用单独的临时实例，检查握手，并在有匹配曲目时尝试解址和小范围读取。测试一次只运行一个，使用当前版本的授权。停用、撤权或换版会取消涉及该插件的测试。测试和解址错误沿 `sources` 或 `player` 公开状态回传。未安装插件时返回商店指引。已装但未选用时返回选源指引。

安装导入包后，「音乐源」仅显示已导入的洛雪脚本。其他协议的插件仍由插件中心管理，已选的其他协议音源会停用。旧 LX 记录继续保留脚本和授权，已分发的 NoraMusic 联调脚本按文件摘要从洛雪列表隐藏。导入时静态读取元数据，按摘要保存副本。启用后可测试并选用。停用或卸载洛雪会取消相关在线播放，保留脚本供再次启用。[LX 桌面规范](https://lxmusic.toside.cn/desktop/custom-source) · [澜音解址接口](../../CeruMusic/docs/guide/plugins/v3/provider.md)

## 7. SDK 和宿主的交付验证

- 插件仓库提供最小 TypeScript SDK 示例、离线曲库和 HTTPS 曲库。示例按锁定的 TypeScript 版本编译后进入 `.nmp` 打包流程。发布候选用桌面内置公钥核对签名及索引历史，宿主测试覆盖商店安装和本地导入。[插件作者说明](../../NoraMusic-Plugins/README.md)
- 运行时回归覆盖超时回收、请求取消、启停重启、权限拒绝或撤销、旧代次回包丢弃、仓库离线或索引损坏、两个 Provider 部分失败、坏包留存、更新成功或失败以及数据回退。
- 双端确认洛雪 `musicUrl` 与澜音 `music.resolve@1` 的初始化、平台与音质匹配、请求头、Range、连续切歌和音源切换。在已启用洛雪后复测旧 LX 附加脚本的文件和 URL 导入。样本协议与使用权限随验收记录保存。
