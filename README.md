<p align="center">
  <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/cover-v1.3.1.png" alt="dsh-message-rewind：发错了，改掉重发 —— 编辑已发送的消息、回滚越界的对话、连文件一起回滚" width="100%">
</p>

<div align="center">

# dsh-message-rewind

**发错了，改掉重发**

[简体中文](README.md) · [English](README.en.md)

[功能](#它能做什么) · [界面](#界面) · [安装](#安装) · [文件回滚](#文件回滚什么能回什么回不了) · [常见问题](#常见问题)

[![许可证 MIT](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT-blue.svg)](LICENSE)
[![npm package](https://img.shields.io/npm/v/dsh-message-rewind.svg?label=npm%20package&color=brightgreen)](https://www.npmjs.com/package/dsh-message-rewind)
[![npm 下载量](https://img.shields.io/npm/dt/dsh-message-rewind.svg?label=npm%20%E4%B8%8B%E8%BD%BD%E9%87%8F&color=orange)](https://www.npmjs.com/package/dsh-message-rewind)
[![DSH Web Plugin](https://img.shields.io/badge/DSH%20Web-Plugin-0f766e.svg)](#%E5%AE%89%E8%A3%85)
[![DSH 支持至 0.4.0-rc.1](https://img.shields.io/badge/DSH-%E6%94%AF%E6%8C%81%E8%87%B3%200.4.0--rc.1-2563eb.svg)](#%E5%AE%89%E8%A3%85)

</div>

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的消息气泡加两个按钮：**编辑**和**回滚**。

- 发错字了？改一下，直接从改后的内容重新开始，不用重开对话。
- 说话越界了？回滚这条消息，它之后的所有对话一起消失。
- 那一轮还改过文件？可以顺手把文件也还原到这条消息之前的样子。

> A DSH plugin that adds **edit** and **rollback** to your own message bubbles. Rolling back truncates every following turn and can optionally roll the recorded file changes back.

---

## 它能做什么

| 你想要的 | 插件怎么帮你 |
| --- | --- |
| 改掉已发送的消息 | 点消息气泡下方的铅笔，改完点「保存并重发」，这条消息之后的内容会被截断，然后按你改后的内容重新开始 |
| 回滚一条越界的消息 | 点回滚按钮（撤销箭头），确认后回到这条消息之前，之后的对话一并丢弃 |
| 回滚后改一改再发 | 回滚会把这条消息的文字和图片放回下面的输入框，直接改、直接发，不用重新打字 |
| 连文件一起还原 | 回滚或编辑时，如果那一轮动过文件且改动记录完整，小窗里会多出一个默认勾选的「还原文件更改」复选框；取消勾选就只回滚对话 |
| 不打扰正在跑的任务 | 有未结束的轮次时直接拒绝操作，不会和正在执行的 turn 抢写 |

只有你自己发出的普通消息才有编辑和回滚两个按钮；一轮运行中被追加的 steering 行不提供编辑/回滚。「复制」按钮仍在，位置不变。

内置指令（如 `/goal`）的那条气泡是另一个节点，它只提供回滚按钮：指令不是消息，没法当作提示词重发，所以不做编辑。回滚它会把指令连同它之后的对话一起丢弃，并把指令原文放回输入框，你可以改完再发。

## 界面

自己发出的消息，气泡下方会多出「编辑 / 回滚 / 复制」三个按钮：

<img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/message-actions-v1.3.0.png" alt="消息气泡下方的编辑、回滚、复制按钮" width="760">

点铅笔或回滚按钮之后，小窗直接出现在那个按钮正下方，并用一个小箭头指向它；点窗外或按 Esc 就收起。编辑窗一打开就会读出这条消息之后记录到的文件改动，默认只显示一行「已记录 N 处文件改动」，展开才看具体路径。改动记录完整时，文件列表下面有一个默认勾选的「还原文件更改」复选框；记录不完整时复选框不出现，只能回滚消息：

| 编辑小窗：默认勾选「还原文件更改」 | 回滚确认：同样是默认勾选 |
| :---: | :---: |
| <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/edit-dialog-v1.7.0.png" alt="编辑小窗：文件改动下方是默认勾选的「还原文件更改」复选框" width="360"> | <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/rollback-dialog-v1.7.0.png" alt="回滚确认：文件改动下方同样是默认勾选的「还原文件更改」复选框" width="360"> |

取消勾选后，下方的「文件会还原到这条消息之前」提示会一起消失，这次只回滚对话：

<img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/restore-files-unchecked-v1.7.0.png" alt="取消勾选「还原文件更改」后提示消失，只回滚对话" width="360">

小窗跟着按钮走：窗口底部放不下时自动翻到按钮上方，窄屏下收窄到屏幕宽度，亮色主题也保持同一套层级：

| 靠近底部时翻到上方 | 窄屏（390px） | 亮色主题 |
| :---: | :---: | :---: |
| <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/popover-flip-v1.3.0.png" alt="小窗翻到按钮上方，箭头朝下指向按钮" width="240"> | <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/popover-narrow-v1.3.0.png" alt="窄屏下小窗收窄到屏幕宽度" width="240"> | <img src="https://raw.githubusercontent.com/xCube007/dsh-message-rewind/main/img/popover-light-v1.3.0.png" alt="亮色主题下的回滚小窗" width="240"> |

有文件改动时，快照失效或记录不完整、工作区不在 Git 仓库等限制也会直接标在小窗里，不用等到操作失败才知道。

## 安装

需要 DSH 0.2.2-rc.1 及以上（0.2.x–0.4.x），Node.js ≥ 20；已在 0.2.2-rc.1、0.2.2-rc.3 上实测跑通，新的 `/api` Fetch 路由传输在 0.2.2-rc.5、0.2.3-alpha.4 上复核通过，接口面在 0.3.0-rc.1、0.3.0-rc.2、0.3.0-rc.3、0.3.0-rc.4 与 0.4.0-rc.1 上逐项复核（0.3.0-rc.4→0.4.0-rc.1 的升级说明里，只有 `workspace/session-stop` 请求改为 `sessionIds` 影响本插件，现已兼容新旧结构；其余接口无破坏性变化；回滚后回填输入框也随本版恢复）。宿主启动时会按 `engines.dsh` 校验，低于该版本会拒绝加载。

### 从 npm 安装（推荐）

包已发布到 npm：[dsh-message-rewind](https://www.npmjs.com/package/dsh-message-rewind)，也在[插件市场](https://awesome-dsh-plugin.com/p/xCube007/dsh-message-rewind/)里。

最省事的一条命令：

```bash
dsh plugin --profile web add dsh-message-rewind
```

也可以直接在 DSH 里装：**设置 → 插件 → 搜索 `dsh-message-rewind`**。

习惯自己改配置的话，手动安装等价于下面三步：

1. 在 profile 的 `package.json`（`~/.dsh/profiles/<profile>/package.json`）里加依赖：

   ```json
   {
     "dependencies": {
       "dsh-message-rewind": "^1.7.0"
     }
   }
   ```

2. 在同一个 profile 的 `cordis.patch.yml` 里挂上插件：

   ```yaml
   - insert:
       - id: message-rewind
         name: 'dsh-message-rewind'
   ```

3. 在该 profile 目录执行 `pnpm install`，然后重启 DSH（或在「设置 → 插件」里启用）。

### 从源码安装（想改代码时用）

```bash
git clone https://github.com/xCube007/dsh-message-rewind.git D:/Code/dsh-message-rewind
```

依赖写成链接形式，其余步骤相同：

```json
"dsh-message-rewind": "link:D:/Code/dsh-message-rewind"
```

### 装好之后

DSH 启动日志里会出现 `message-rewind` 且状态为 active；刷新页面，你自己消息的气泡下方就会多出「编辑 / 回滚 / 复制」三个按钮。

## 使用

1. 点铅笔 → 按钮下方弹出小窗，改完点「保存并重发」。
2. 点回滚按钮（撤销箭头）→ 点「回滚」，回滚这条消息及其后的全部对话；被回滚这条消息的文字和图片会放回下方输入框，方便改完重发（图片回填的是 DSH 已保存的规范化版本；其他文件附件暂不回填）。
3. 小窗打开时就会读取这条消息之后记录到的文件改动：默认折叠成一行「已记录 N 处文件改动」，点开可看路径；改动记录完整且有改动时，还会多出一个默认勾选的「还原文件更改」复选框：
   - **勾选**（默认）：文件恢复成这条消息之前的内容；
   - **取消勾选**：文件保持现状，只回滚对话；
   - 选好后，点「保存并重发」或「回滚」执行。

快照失效或记录不完整、还有排队中的消息、工作区不在 Git 仓库等情况会在小窗里用一行提示说明。

如果检查失败，或确认时会话已有新记录，请点「重新检查」。这一步只刷新预览，不执行回滚。核对新的文件列表后再确认；编辑草稿和之前的勾选状态会保留。

## 文件回滚：什么能回、什么回不了

**能回**：文本文件的新建、修改、删除——包括同一轮里「先新建再删掉」这类组合。

**回不了时会直接报错，不会静默跳过**：

| 情况 | 结果 |
| --- | --- |
| 二进制文件 | 无法回滚（只记录了文本 diff） |
| 单个文件超过记录器的文本大小上限 | 没有保存可回滚的内容，无法回滚 |
| 重命名文件 | 记录器只按新路径记录，无法恢复旧路径：纯重命名会直接拒绝，改过内容的重命名只能回滚新路径的内容 |
| 工作区不在 Git 仓库内，且文件是被 shell 命令改的 | 无法记录，因而无法回滚；在该目录 `git init` 后可完整记录 |
| 单轮改动的文件数超过记录上限（默认 500） | 记录被截断，视为快照不完整，只能回滚消息 |
| 会话重启或释放后，早先的快照已过期 | 提示「文件改动快照不可用或记录被截断」，此时只能回滚消息 |
| 后续修改与记录的差异冲突，或回滚计划生成后文件又变了 | 拒绝覆盖并显示文件路径；若撤销已写入的改动时也发生冲突，会列出需人工检查的文件 |
| 这个会话没有工作区 | 只能回滚消息 |

同一插件实例会串行处理涉及同一路径的回滚。写入、删除及失败撤销前都会复核内容，但无法锁住外部编辑器，请避免在回滚过程中同时保存。恢复已删除文件需要文件系统支持硬链接。记录器比较的是补上结尾换行之后的文本，所以回滚一个本来没有结尾换行的文件时，会补一个换行。

## 常见问题

**Q：回滚之后，侧边栏是不是会多出一条对话？**
通常只留一条对话。DSH 的会话日志只能追加，插件会先创建截断后的新会话，再打开它并清理原会话。会话 ID 会变，标题通常沿用原会话；回滚第一条消息时可能先显示默认标题。

如果新会话打开失败、原会话有新记录，或清理凭证过期，插件会保留原会话。看到「回滚已完成」提示时，请刷新会话列表查看新会话，不要重复回滚或重发。

置顶会跟着新会话走（会排在置顶区最前）；但「手动排序」的位置保存在浏览器本地，插件读不到，新行会落在分组末尾，需要手动拖回原位。

**Q：原会话的记录还能找回吗？**
正常情况下会被直接删除，不进入归档。只有当运行中的原会话摘不掉，或日志目录被占用、删不掉时，才会退回归档兜底；失败也不会静默丢日志。

**Q：为什么带附件的消息不能编辑？**
附件是作为消息内容的一部分存下来的，编辑只支持纯文本消息。带附件的消息可以回滚。

**Q：编辑/回滚按钮是灰的，提示「当前有未结束的轮次」？**
先停止正在运行的任务再操作；轮次结束前按钮不可用。另外，如果有排队中的消息，它们会随被回滚的记录一起作废——小窗里会提示。

**Q：看不到按钮？**
确认插件已在「设置 → 插件」里启用、并且刷新过一次页面；另外只有你自己发的消息才有这两个按钮。

## 卸载

从 profile 的 `package.json` 里删掉 `dsh-message-rewind` 依赖，并删掉 `cordis.patch.yml` 里对应的 `insert` 段，`pnpm install` 后重启 DSH。

## 反馈

遇到问题或想加功能，欢迎提 [Issue](https://github.com/xCube007/dsh-message-rewind/issues)。

## 开发

想改代码或自己发版，看 [CONTRIBUTING.md](https://github.com/xCube007/dsh-message-rewind/blob/main/CONTRIBUTING.md)。

## License

MIT
