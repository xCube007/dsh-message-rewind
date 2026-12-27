# 开发与发布

面向改代码、发版的人。用法和安装看 [README.md](README.md)。

## 本地开发

```bash
git clone https://github.com/xCube007/dsh-message-rewind.git
```

在 profile 里用链接方式装（`"dsh-message-rewind": "link:D:/Code/dsh-message-rewind"`），然后：

- 改了 `index.js`：在「设置 → 插件」里把插件关掉再打开即热重载。
- 改了 `client.js`：客户端会通过 `/plugins/events` 收到 bundle 变更并重新 import，必要时刷新一次页面。

无外部依赖，Node 直接跑自检：

```bash
node manifest.test.js # 包元数据：engines.dsh、manifestVersion、客户端 bundle id 与包名一致
node rewind.test.js   # 切点 / diff 逆向数学、真实 inbox splice 顺序、迟到记录归属
node files.test.js    # 文件回滚：新建、删除、修改、无结尾换行、BOM、冲突拒绝、无 hunk 拒绝、跨轮回卷、undo、原子写失败、链接越界
node index.test.js    # Host 端：路由/错误码、purge 越权拒绝、失败分支清理、继承队列清理、DSH_HOME 解析、undo 失败错误码
node client.test.js   # 客户端：用 stub React 跑主交互（渲染按钮 → 编辑 → inspect → execute → purge → 错误本地化），以及写入无超时、时区透传、可访问性原因、IME Esc 和小窗定位数学
```

`npm test` 会依次跑这五个文件。

## DSH 版本兼容

- `package.json` 的 `engines.dsh` 是宿主**加载前**的硬门槛（`@deepseek-ai/dsh-app-boot` 的 `evaluatePluginCompatibility`，语义是 `semver.satisfies(..., { includePrerelease: true })`）：范围不匹配时整个 bundle 被拒绝加载，不是只坏一个功能。
- 当前声明 `>=0.2.2-rc.1 <0.5.0-0`：0.2.1 系列上开发，`0.2.2-rc.1` 与 `0.2.2-rc.3` 实测通过（0.2.2 移除了 Host 的 `sessionController.inspect`，改用 `ctx.sessionQuery.readSession` 读取会话事件与 header；Host 侧的 `/message-rewind` 路由正常注册；客户端用到的 `conversation.chat.node`、`conversation.chat.user.content`、`shell.overlay` 槽位与 `sessionId` / `useSession` / `renderFactorySlot` 标准 props 在 `0.2.2-rc.1`～`0.2.2-rc.3` 的槽位契约里都存在）。rc.2 / rc.3 对插件用到的接口都是加法（新增 `inspectSession`、`hoc` 槽位、空 prompt 续答等），没有破坏性变更。0.4.0-rc.1 复核后把上限从 `<0.4.0-0` 放宽到 `<0.5.0-0`；`workspace/session-stop` 同时携带旧的 `sessionId` 与新的 `sessionIds`，声明范围内的新旧宿主都能停止被放弃的子会话。
- `0.2.3-alpha.2` 复核结论（#4）：报告者在 alpha.2 上看到 `/message-rewind` prefix 路由的未认证请求仍是 401，但已认证请求的 body 到处理器时为空（`JSON.parse` 失败），每次调用都是 HTTP 400。按 alpha.4 的包做最小复现**没有重现这个空 body**（handler 拿到的 `IncomingMessage` 带完整 body，开 gzip 也一样），所以这里不把它记成 0.2.3 的通例，也不作为根因；能确认的是 `/api` carrier 的精确 Fetch 路由在 alpha.4 与 0.2.2-rc.5 上都可用，插件因此整体改走 `/api`，不再依赖 prefix 路由的请求体投递。`index.test.js` 用真实 `Request` 驱动每条路由覆盖了这条路径。
- `0.2.2-rc.4` / `0.2.2-rc.5` 复核结论：**接口面无变化，插件未改代码**。DSH 安装目录的 `docs/upgrade-guide/` 里 rc.3 之后只有两条，都不涉及本插件：rc.3→rc.4 是 LLM 拒答错误码 `MALFORMED_RESPONSE`→`CONTENT_REFUSED`，rc.4→rc.5 是网页搜索默认改走旧版 Messages 搜索。在 rc.5 上逐项确认仍保持原契约：`sessionQuery.readSession`（`{events, session}`）、`sessionController.fork({sessionId, atSeq})` / `create` / `prompt(request, signal)`、`workspaceChanges.diff(sessionId, seq, index, signal)` / `summary(sessionId, seq)`、`workspaceController.archive/unarchive/unpinSession`、`webServer.prefixes` + `register({kind:'prefix'})`、`connection.admit`、`sessions.liveEntryFor` / `detachEntered`、`sessionProjectionCache.requireTable`、事件 `workspace/session-stop` 与 `api-session/removed`、日志事件 `user/message` / `turn/start` / `turn/end` / `workspace/changes` / `agent/inbox/spliced`，以及上面那三个槽位。当时运行中的 rc.5 上 `POST /message-rewind/inspect` 返回 401（说明请求走到了插件自己的 `admit` 分支，未知路径则是 405），可证明路由照常注册。rc.5 也仍未提供官方删除会话 API，所以 `purge()` 手工 detach + 删目录那套继续保留。
- `0.3.0-rc.1` 复核结论：**只有版本声明过期，接口面无变化，插件未改代码**。从 `0.2.3-alpha.4` 到 `0.3.0-rc.1`，安装目录 `docs/upgrade-guide/` 里相邻的目录只有 `v0.3.0-alpha.1`，其唯一一条是移除实验性内置 `@deepseek-ai/dsh-client-ui-rewind` bundle 及其 `ctx.rewind` 服务、`rewind` Remote 与已发送消息下的撤回控件——本插件自带 `/api/message-rewind/*` 路由和自己的客户端槽位注册，既不引用该 bundle 也不调用 `ctx.rewind`，不受影响。在 rc.1 上逐项确认仍保持原契约：`sessionQuery.readSession` 仍返回 `{events, session}` 且缺会话错误码仍是 `SESSION_QUERY_SESSION_NOT_FOUND`；`sessionController.create({workspaceId, cwd, agentPreset})` / `fork({sessionId, atSeq})` / `prompt({requestId, sessionId, mode, content}, signal)`；`workspaceChanges.diff(sessionId, seq, index, signal)` / `summary(sessionId, seq)`；`workspaceController.archiveSession({sessionId, stopActivity})` 在 Host 侧仍是对象参数（改成位置参数的只有 Client 侧封装）、`pin/unpin/unarchiveSession({sessionId})`；`workspaceRegistry.list()` / `pinnedSessionIds` / `archivedSessionIds`、`Workspace.detachSession`；`sessions.liveEntryFor` / `detachEntered`；`sessionProjectionCache.requireTable`；`connection.fetch.register({path, methods, requestBody: 'buffered', fetch})`；事件 `workspace/session-stop` 与 `api-session/removed`；日志事件 `user/message` / `turn/start` / `turn/end` / `workspace/changes` / `command/run` / `agent/inbox/spliced`（`target: 'next-turn'` 仍有效）；客户端 `conversation.chat.node` 仍接受 `user` 与 `command-input` 键，`conversation.chat.user.content` Factory 仍收 `content` / `loadImage` / `facts` / `interactive`，`renderFactorySlot` / `sessionId` / `loadImage` / `useSession` 仍是 Chat 渲染器的 props，`shell.overlay` 仍在，`ctx.sessions.list.getSnapshot().byId` / `refresh()` / `binding(id)` 与 `conversation.input.requestDraftInitialization(binding, {prompt, whenDraftExists})`（含 `'replace'`）仍在。rc.1 的插件管理器把本 bundle 判为 `incompatible-version` 并整包跳过（`rows: []`），所以本次只把 `<0.3.0-0` 放宽到 `<0.4.0-0`，没有改代码。
- `0.3.0-rc.2` 复核结论：**接口面无变化，插件未改代码**。rc.1→rc.2 的安装目录 `docs/upgrade-guide/v0.3.0-rc.2/` 只有一条（CUA 包移出实验组后的 `make clean` 清理），与本插件无关。另把 npm 上 rc.1 与 rc.2 的 25 个相关包按 `src` 逐文件比对：`dsh`、`dsh-app-boot`、`dsh-agent`、`dsh-api-remote-access`、`dsh-api-session-controller`、`dsh-api-workspace-controller`、`dsh-base`、`dsh-client-connection`、`dsh-client-hmr`、`dsh-client-modules`、`dsh-client-ui-chat`、`dsh-client-ui-conversation`、`dsh-client-ui-renderer`、`dsh-client-ui-session`、`dsh-client-ui-slots`、`dsh-client-ui-workspace`、`dsh-session-format`、`dsh-session-projection-cache`、`dsh-session-query`、`dsh-session-store`、`dsh-web`、`dsh-web-app`、`dsh-web-frontend`、`dsh-workspace`、`dsh-workspace-changes` 中，只有 `dsh-api-session-controller`（`src/client/sessions/projection-store.ts`）、`dsh-client-ui-chat`（`src/client/conversation-nodes/tool.ts`）、`dsh-session-projection-cache`（`src/index.ts`）各有 1–2 行注释/文档路径改动，没有功能变化。运行中的 rc.2 上复核：bundle 正常加载（无 `incompatible-version`、无插件错误），客户端 `conversation.chat.node` 的 `user` / `command-input`（priority `-1`）与 `shell.overlay` 的 `message-rewind.dialog` 都是 `active: true`；Host 侧 `sessionController.create/fork/prompt`、`sessionQuery.readSession`、`workspaceChanges.summary/diff`、`workspaceController.archive/unarchive/pin/unpinSession`、`workspaceRegistry.list/pinnedSessionIds/archivedSessionIds` 与 `Workspace.detachSession`、`sessions.get/flush/liveEntryFor/detachEntered`、`sessionProjectionCache.requireTable`、`connection.fetch.register`、事件 `workspace/session-stop` / `api-session/removed`，以及客户端 `sessions.list.getSnapshot().byId` / `refresh()` / `binding(id)`、`uiWorkspace.openSession`、`conversation.input.requestDraftInitialization(..., {whenDraftExists: 'replace'})`、`renderFactorySlot` / `useSession` / `loadImage` 等 props 都保持原契约。本次同样只同步徽章和安装说明，未改代码。
- `0.3.0-rc.3` 复核结论：**接口面无变化，插件未改代码**。rc.2→rc.3 的安装目录 `docs/upgrade-guide/v0.3.0-rc.2/` 有 4 条，都不涉及本插件：chat 预设只保留 `web_search` / `web_fetch` 并省略常规工作目录提示（`dsh-tool-registry-native` 新增 `allow`，`dsh-working-directory-context` 新增 `required`，web-app / sdk-preset 的 chat patch 随之调整）、Computer Use 的 `offerSkill` 默认改为 `true`、`ui-cua.enabled` 默认改为 `true`、CUA 原生构建产物清理。另把 npm 上 rc.2 与 rc.3 的 380 个公开 `@deepseek-ai/*` 包按 tarball 内每个文件逐字节比对（`package.json` 除外）：32 个包有差异，实际源码变化只在 `dsh-app-cast`、`dsh-client-ui-approval`、`dsh-client-ui-user-questions`、`dsh-cordis-client-runner`（`slot-catalog.ts` 只新增 `app-cast.overlay` 与一个 occupant）、`dsh-cordis-host-runner`（`api-catalog.ts` 只新增 app-cast / user-questions 条目并改 working-directory 注释）、`dsh-cua`、`dsh-cua-animations`、`dsh-tool-registry-native`、`dsh-user-questions`、`dsh-working-directory`、`dsh-working-directory-context`，以及 CUA 原生 DLL、两份 chat preset 和文档；其余只是 `lib` 里内嵌的版本号 / commit 串，或 `dsh-api-remotes` 里 userQuestions 生成的 Remote schema。本插件用到的 Host 与 Client 包（`dsh-api-session-controller`、`dsh-api-workspace-controller`、`dsh-api-remote-access`、`dsh-workspace-changes`、`dsh-workspace`、`dsh-session-query`、`dsh-session-store`、`dsh-session-projection-cache`、`dsh-app-boot`、`dsh-client-connection`、`dsh-base`、`dsh-web`、`dsh-session-format`、`dsh-client-ui-slots`、`dsh-client-ui-chat`、`dsh-client-ui-conversation`、`dsh-client-ui-renderer`、`dsh-client-ui-session`、`dsh-client-ui-workspace`、`dsh-client-ui-primitives`）除 `package.json` 版本号外逐字节一致。运行中的 rc.3 上复核：`include:message-rewind` 为 `enabled: true`、`fiberPhase: active`；live Slots 里 `conversation.chat.node` 的 `user` / `command-input`（priority `-1`）与 `shell.overlay` 的 `message-rewind.dialog` 都是 `active: true`，`conversation.chat.user.content` Factory 仍在。本次同样只同步徽章、安装说明和版本号，未改代码。
- `0.3.0-rc.4` 复核结论：**接口面无变化，插件未改代码**。安装目录 `docs/upgrade-guide/` 里最新仍是 `v0.3.0-rc.2`，没有 `v0.3.0-rc.3` 一节，rc.3→rc.4 没有升级指南条目。另把 npm 上 rc.3 与 rc.4 的 380 个公开 `@deepseek-ai/*` 包按 tarball 内每个文件逐字节比对（`package.json` 除外）：只有 10 个包有差异。源码变化只有 `dsh-tool-bash`（`src/index.ts`：`description` 在模型 schema 里仍必填，执行参数校验与呈现允许省略）、`dsh-client-ui-tool`（`src/client/tool/models/terminal-card-model.ts`：shell 调用识别改用 block 元数据）以及 `dsh-cua-windows` 的 `native/bin/win-x64/*` 原生二进制；其余 7 个只是内嵌版本号 / commit 串（`dsh-client-modules` 的 commit、`dsh-client-ui-connectors` / `dsh-client-ui-settings-account` / `dsh-client-ui-settings-general` / `dsh-client-ui-sidebar` / `dsh-timeline` 的版本号、`dsh-exec-host` 的 daemon 版本头）。本插件用到的 20 个 Host/Client 关键包（`dsh-api-session-controller`、`dsh-api-workspace-controller`、`dsh-api-remote-access`、`dsh-workspace-changes`、`dsh-workspace`、`dsh-session-query`、`dsh-session-store`、`dsh-session-projection-cache`、`dsh-app-boot`、`dsh-client-connection`、`dsh-base`、`dsh-web`、`dsh-session-format`、`dsh-client-ui-slots`、`dsh-client-ui-chat`、`dsh-client-ui-conversation`、`dsh-client-ui-renderer`、`dsh-client-ui-session`、`dsh-client-ui-workspace`、`dsh-client-ui-primitives`）除 `package.json` 版本号外逐字节一致。运行中的 rc.4 上复核：`include:message-rewind` 为 `enabled: true`、`fiberPhase: active`；live Slots 里 `conversation.chat.node` 的 `user` / `command-input`（priority `-1`）与 `shell.overlay` 的 `message-rewind.dialog` 都是 `active: true`，`conversation.chat.user.content` Factory 仍在。本次同样只同步徽章、安装说明和版本号，未改代码。
- `0.4.0-rc.1` 复核结论：**需要代码适配**。安装目录 `docs/upgrade-guide/` 从 0.3.0-rc.4 之后的相邻目录只有 `v0.4.0-alpha.1`、`v0.4.0-alpha.2`、`v0.4.0-alpha.3`；逐条核对后，唯一命中本插件的是 `v0.4.0-alpha.2/workspace-session-stop-session-ids`：`workspace/session-stop` 的请求从 `{ sessionId }` 改为 `{ sessionIds }`。`index.js` 清理被放弃的子会话时改为同时发送 `{ sessionId, sessionIds: [sessionId] }`，新旧声明范围内的宿主都能读到；正常回滚源会话仍走 `flush` + `detachEntered`，不经过这个事件。其余升级项均不涉及本插件：workspace 存储域 v3 只移除 `Workspace.path` / `status()`（插件只用 `id` / `sessionIds` / `detachSession`）；`workspaceId` / `cwd` 语义变化与插件“只传其一”的 `sessionController.create` 调用一致；正文宽度变量只重置两个 width 变量，插件只用仍被官方 Chat 样式使用的 `--dsh-content-font-*`；`cordis-event-options`、`cordis-associate-colon`、`transcript-width-variables`、`client-commands`、`session-search-*` 等未被插件触达。按 0.4.0-rc.1 源码/运行契约复核仍兼容：`sessionQuery.readSession` 返回 `{session, events}` 且缺会话错误码仍是 `SESSION_QUERY_SESSION_NOT_FOUND`；`sessionController.create({workspaceId|cwd, agentPreset})` / `fork({sessionId, atSeq})` / `prompt({requestId, sessionId, mode, content, clientTimeZone}, signal)` / `updateQueue({sessionId, itemId, action:{kind:'remove'}})`；`workspaceChanges.summary/diff` 及 `WorkspaceChangesSummary` / `WorkspaceFileDiff` 字段；`workspaceController.archiveSession({sessionId, stopActivity})` / `unarchiveSession` / `pinSession` / `unpinSession` 对象参数；`workspaceRegistry.list/pinnedSessionIds/archivedSessionIds`、`Workspace.id/sessionIds/detachSession`；`sessions.get/flush`、`liveEntryFor` / `detachEntered`（TypeScript `private`，运行时仍在）与 `session.seq` 的“下一序号=日志长度”语义；`sessionProjectionCache.requireTable`（同样为 TS private，运行时仍在）；`connection.fetch.register({path, methods, requestBody:'buffered', fetch})`；事件 `api-session/removed(sessionId)` 与日志事件 `user/message` / `turn/start` / `turn/end` / `workspace/changes` / `command/run` / `agent/inbox/spliced`。客户端 `conversation.chat.node` 仍接受 `user` 与 `command-input` 键，`conversation.chat.user.content` Factory 仍收 `content` / `loadImage` / `facts` / `interactive`，`node` / `sessionId` / `renderFactorySlot` / `loadImage` / `useSession` 仍会注入，用户消息和命令节点数据字段未变，`shell.overlay`、`ctx.sessions.list.getSnapshot().byId` / `refresh()` / `binding(id)`、`uiWorkspace.openSession` 以及回填输入框用的 `ctx.get('conversation').input.requestDraftInitialization(binding, { prompt, whenDraftExists: 'replace' })` 均仍在。同时恢复了 1.7.8 移除的“回滚后回填输入框”，并补上图片回填：文字走 `requestDraftInitialization(..., { whenDraftExists: 'replace' })`（普通消息和内置指令都回填）；图片先经 `binding.session.readAttachment(ref)` 读回 DSH 持久附件字节，再 `new File(...) + conversation.createDrafts(sessionId, files, ordinary)` 生成草稿，最后用 `conversation.input.for(binding.ctx).addAttachments(ids)` 加进输入框；读取或建草稿失败只告警，不回滚已完成的操作；非图片文件附件仍不回填。`readAttachment` / `createDrafts` / `addAttachments` 在 0.2.2-rc.5、0.3.0-rc.5、0.4.0-rc.1 的客户端包里都存在（`createDrafts` 不在 `IConversation` 类型接口内，已做运行时 feature-detect）。`index.test.js` 断言 `parallel` 同时收到 `sessionId` 与 `sessionIds`；`client.test.js` 覆盖文字回填、文字+图片回填、纯图片无文本回填、单张图片读取失败时其余图片仍回填且回滚不受影响、编辑重发不改草稿。
- 0.2.2 客户端另有两个契约变化（都已在 `client.js` 适配）：
  - keyed 槽位同优先级重复注册会直接抛错（`keyed slot "conversation.chat.node" already has an entry for key "user" at priority 0`），覆盖官方行必须换一个更低的 `priority`——插件用 `priority: -1` 明确覆盖官方 user 行，不再祈祷注册顺序。
  - `ctx.uiWorkspace.openSession(id)` 只打开客户端会话目录里已知的会话；Host 通过 RPC 新建的子会话只经 `api-session/added` 广播异步进入目录，存在竞态。所以 `execute` 成功后先用 `ctx.sessions.refresh()` 把子会话拉进目录，再 `openSession`（失败则保留源会话、不执行 purge）。
- 升级 DSH 并验证后，同步改这个范围、`README*` 的安装要求，以及 `manifest.test.js` 里的正则。
- `client.js` 里 `window.__ModuleLoader__.load({ id })` 必须等于包名，否则该 client entry 永远 pending、web boot 失败；`manifest.test.js` 会拦住不一致。

## 目录结构

```
index.js            Host 端：路由、鉴权、inspect/execute/purge、会话 fork 与清理
rewind.js           纯函数：切点计算、反向应用 diff、重建 diff 某一侧
files.js            文件回滚：计划（只读校验）→ 落盘 → 失败自动撤销
client.js           浏览器端：消息气泡 actions、锚定在按钮下方的编辑/回滚小窗
locale/{zh,en}.json 插件显示名与描述
cordis.patch.yml    bundle patch
*.test.js           自检（node 直接跑，无测试框架依赖）
```

## 设计说明：为什么每次回滚都会换一个会话

这是 DSH 的存储模型决定的，不是实现偷懒：

- 会话日志（`session.v4.jsonl.zstd`）是**只追加**的，`sessionPersistence` 只提供 `create / open / flush / stat / list`，`truncate` 仅用于崩溃后修复残尾（按字节）。
- 日志格式里唯一能「少掉一段历史」的表达是 `surfaceOp: { op: 'replace', start, end }`，但携带该 op 的事件本身会被渲染 —— 只能「替换成另一条消息」，不能「替换成空」。
- 因此能截断历史的原语只有 `sessionController.fork({ atSeq })`。

所以插件的做法是：fork 出截断后的分支 → 打开它 → 验证后清理原会话。底层 SessionId 会变。正常路径不写归档；若导航失败或会话状态无法确认，保留原会话。摘不掉或日志目录删不掉时尝试归档，不强制停止原会话的新任务。

## 实现要点

- **通信不走自定义 Typert Remote**：第三方插件声明自定义命名空间不会自动生成远端绑定，客户端会一直 `pending`，把 web boot 拖死。
- **也不走 `connection.rpc.handle()`（早期原因）**：Cordis 的服务代理只在**方法调用**时把 `this.ctx` 绑到调用方上下文，而 `connection.rpc` 是 getter，闭包里捕获的是 connection 插件自己的 ctx —— 它没有 `inject: webServer`，注册时会抛 `cannot get property "webServer" without inject`。这条在 0.2.2-rc.5 及以前成立；0.2.3-alpha.4 上 `connection.rpc.handle()` 与 `connection.fetch.register()` 都已能正确归属调用方 fiber（实测）。本插件用后者：不需要信封层，Fetch 路由更直接。
- 最终做法：在 `/api` 上注册三条精确 Fetch 路由（`ctx.connection.fetch.register({ path: '/api/message-rewind/<endpoint>', methods: ['POST'], requestBody: 'buffered', fetch })`），由 `/api` carrier 负责鉴权并按 `requestBody` 缓冲请求体；处理器拿到的就是 Fetch `Request`，`await request.text()` 后自行解析，不再手读 Node 请求流。客户端用同源 `fetch('/api/message-rewind/<endpoint>')` 调用，响应是 `{ ok, value }` / `{ ok, error }`。这也是 `dsh-client-file-upload`、`dsh-plugin-manager`、`liveshare` 在用的官方注册方式；路由随插件 fiber 卸载自动摘除（0.2.2-rc.5 与 0.2.3-alpha.4 实测），同一路径重复注册会直接抛错。
- 早期做法（1.6.0 及以前）：`ctx.webServer.register({ kind: 'prefix', path: '/message-rewind' })` 自建路由，手写 `client-request` / `server-response` 信封，鉴权复用 `ctx.connection.admit(request)`，客户端走 `ctx.connection.rpc.call`。1.7.1 起已整体移除，不再保留版本分支。
- **purge 的删除目标必须自己证明安全**：`sessionId` 先按 `session-<uuid>` 形状校验，再用 `realpath` 把命中目录限定在 sessions root 内（只认 `root/<id>` 与 `root/<slug>/<id>` 两层），绝不把拼接结果直接交给 `fs.rm`。运行中的原会话摘不掉或日志目录删除失败时，退回旧的归档兜底，避免留下“侧边栏里还在、日志已没了”的会话。
- `inspect` 返回 `lastSeq`，`execute` 必须带回该值。会话或文件冲突时不静默扩大范围；涉及相同文件的操作按路径排队到提交或补偿完成。`execute` 成功后才签发一次性 `purgeToken`，有效期 60 秒，`purge` 同时提交原 `sessionId` 和替换 `childId`。更新这组三个接口时需要一起刷新 Host 和 Client。
- Host 侧的失败都带 `rewindCode`，客户端按 code 查 zh/en 字典，拿不到词条才回退到 Host 的原文。`details.files` 用于保留需检查的文件路径。
- UI 侧替换 `conversation.chat.node` 的 `user` 键渲染器（该 slot 的 `replaceRisk` 就是 `shadows-shipped-ui`）：气泡内容仍由官方 `conversation.chat.user.content` 工厂渲染，图标/剪切板兜底是插件自己的 `dmr-` 前缀实现，不再 require `@deepseek-ai/dsh-client-ui-primitives`（官方 practices 明确不要依赖 Client 包）。
- 编辑/回滚不是居中弹窗，而是锚定在**点击的那个按钮下方**的小窗：`popover-geometry` 区域是纯函数（`placePopover`），下方放不下就翻到上方，左右和箭头都被夹在视口内；`client.test.js` 按 `#region` 标记把这段源码抠出来直接跑，所以改定位逻辑要保留那两行标记。
- 小窗只在组件挂载时测一次位置：用 `ResizeObserver`、`scroll`（捕获）和 `resize` 跟随，不靠定时器；点窗外、按 Esc 关闭（`loading` 阶段允许取消；写入进行中按 Esc/点窗外不关闭）。`inspect`/`purge` 带 30s 超时；`execute` **不设超时**——Host 一旦开始回滚文件/建分支就无法撤回，客户端超时只会把已成功的写入误报成失败（过期的读响应按 token 丢弃，不会把已关闭的小窗重新拉起来）。
- **重命名文件不做“假装成功”的写入**：记录器对 `git mv` 只按新路径记录，纯重命名在 `invert()` 里会被 `unsupported-diff` 拒绝（无 hunk 的两侧都存在）；改过内容的重命名仍无法恢复旧路径，README 里已写明。
- **prompt 失败会清掉刚建的分支**（`execute` 的 catch 调 `purge(childId)`，尽力而为），避免侧边栏残留空会话；重发消息会把浏览器的 `clientTimeZone` 透传给 Host 的 prompt。
- **置顶随新会话迁移**：`forkOrCreate` 拿到新 id 后、源会话被 purge 前，若源 id 在 `pinnedSessionIds` 里，用 `ctx.workspaceController.pinSession({ sessionId: childId })` 给新分支补图钉；该 API 会把 id prepend 到置顶最前，失败要吞掉（不能影响回滚）。手动排序位置存在客户端 localStorage（`dsh.workspace.view.v5`），Host 读不到，故不迁移，README 已注明。
- **undo 失败保留 `file-restore-failed`**：catch 里抛带稳定 code 的 `userError`，客户端才会提示“部分文件需人工检查”，而不是退化成 `unknown` 的通用失败。

## 发布新版

推 `v*` tag 会触发 `.github/workflows/release.yml`：检出该 tag、跑 `npm test`、打包两份 tarball、从 annotated tag 读取描述创建或更新 GitHub Release，并发布到 npm。也可以在 Actions 里手动运行该 workflow（`workflow_dispatch`，填已有 tag）补发失败的步骤：`npm view` 发现该版本已存在时，工作流会跳过 npm 发布；GitHub Release 已存在时重写正文并用 `--clobber` 重传资产。

npm 发布使用 Trusted Publishing（OIDC），不在本机或仓库保存 npm Token。npm 包设置里的 Trusted Publisher 应指向 GitHub Actions、仓库 `xCube007/dsh-message-rewind`、工作流 `release.yml`，允许 `npm publish`；`release.yml` 里的 `id-token: write` 权限是必须的。新建的 Trusted Publisher 在首次成功发布前显示 Pending validation，需在两天内用该工作流发布一个新版本才会绑定为可用；过期只能删除并重建。

发新版（GitHub Release 与 npm 均由 CI 发布）：

```bash
npm version patch --no-git-tag-version   # 只改 package.json 版本号
npm test
git add package.json && git commit -m "chore: release <version>"
git tag -a v<version> -m "## 改动……"       # annotated tag 的描述就是 Release notes
git push --follow-tags
```

推送后看 `release` 工作流；`npm publish` 成功不等于已经上线，以 `npm view dsh-message-rewind dist-tags` 确认 `latest` 指向新版本。已发布的版本不能再覆盖，必须发新的版本号。Actions 不可用时手动兜底（仍有 npm 的登录与二次验证步骤，且需先打好包）：

```bash
npm publish
gh release create v<version> --title "dsh-message-rewind v<version>" --notes-from-tag \
  dsh-message-rewind-<version>.tgz dsh-message-rewind.tgz
```

注意：`npm version` 默认会自己建一个只有版本号的 tag，那样 Release notes 只有一行；所以用 `--no-git-tag-version` 再手动打 annotated tag。同名 tag 已存在时不要再 `git tag`（会报 already exists）。

### Release 资产

每个 Release 必须附两份相同的 tarball（release workflow 已自动完成）：带版本号的 `dsh-message-rewind-<version>.tgz`，以及**文件名不带版本号**的 `dsh-message-rewind.tgz`。

插件列表（awesome-dsh-plugin）的 `tarball:` 指向
`https://github.com/xCube007/dsh-message-rewind/releases/latest/download/dsh-message-rewind.tgz`：`latest/download/` 只在请求时解析 `latest`，文件名按字面取，所以资产名一旦带版本号，下一次发版后这个链接就会 404。

两个必须遵守的约束：

1. **`package.json` 的 `name` 必须与 `client.js` 里 `window.__ModuleLoader__.load({ id })` 完全一致** —— 宿主按包名把客户端 bundle 挂进 boot roster，不一致会导致该 entry 永远 pending、web boot 失败。
2. 当前发布的是非 scoped 的 `dsh-message-rewind`；`access: public` 对它是 no-op，保留是为了以后改回 scoped 包时不出错。

发布前 `npm test` 和 `npm pack --dry-run` 都必须过（`prepublishOnly` 已自动跑测试；CI 在 `.github/workflows/test.yml` 里跑 Node 20/22/24 × Linux/Windows）。

### README 截图

README 里的截图文件名**必须唯一**（带版本后缀，如 `img/edit-dialog-v1.3.0.png`），README 和 `screenshots.json` 都引用同一个名字、URL 用 `main`：raw CDN 对同名路径缓存很久（加 `?v=` 查询参数也不会失效），只要不再同名覆盖，`main` 路径就是稳定的。**每次换图都要换文件名**，并逐个确认返回 200、大小与本地一致。

## 插件市场（awesome-dsh-plugin）
条目已收录：`data/plugins/xCube007__dsh-message-rewind.yml`（awesome-dsh-plugin 仓库，2026-10-30 合并）。三类更新方式不同：

- **版本号 / 安装命令 / capabilities**：自动。市场每晚 02:23 UTC 构建时 probe npm 的 `dist-tags.latest`，npm 发了版，卡片和详情页自己会变；安装命令会显示成 `dsh plugin --profile web add dsh-message-rewind`。
- **截图**：自动。市场只认本仓库根目录 `screenshots.json` 里列出的文件（构建时转成 `raw.githubusercontent.com/.../HEAD/img/...`），改完推送即可，不用提 PR；新增的图必须加进这个清单才会展示。
- **描述 / 分类 / icon / tarball 链接**：要 PR。只改 `data/plugins/xCube007__dsh-message-rewind.yml` 那一条；市场那边的两个 README 是生成物，禁止手改。
