# AskAgent X

> Extend every agent. Keep control.

AskAgent X 是一个面向本地 Agent 的体验增强与扩展平台。当前仓库建立了共享安全内核、平台检测、Skills 模块、Ink `askx` CLI 与 Nuxt 4 本地管理界面的基础架构。Web 使用 shadcn-vue、Reka UI、Tailwind CSS v4 与 Nuxt i18n，颜色通过 PG DS 语义 token 统一管理。

## 环境要求

- Node.js 22+
- npm、pnpm 11+、Yarn Classic 或 Bun（发布包安装任选其一；仓库开发使用 pnpm 11+）

## 文档导航

| 文档 | 内容 |
| --- | --- |
| [CLI 命令索引](./docs/cli.md) | 按使用场景快速定位命令和对应 API |
| [基础与 Web API](./docs/cli-base.md) | 安装、诊断、清空、Web 服务、Token 和卸载命令 |
| [Skills API](./docs/cli-skills.md) | 所有 Skills 命令、参数、副作用和示例 |
| [本地安装验证](./docs/npm-local-preview.md) | 使用不同包管理器验证 tarball、持续观察、升级与卸载 |
| [Agent 开发指南](./AGENTS.md) | 仓库结构、package 导航与开发约束 |

## 开始使用

```bash
pnpm install
pnpm check
pnpm askx doctor
pnpm askx clear
pnpm askx clear --links
pnpm askx clear --skills
pnpm askx clear --backup-name "调整配置前"
pnpm askx clear --no-backup
pnpm askx platforms list
pnpm askx platforms add --name "Team Agent" --dir ~/team-agent/skills --yes
pnpm askx skills scan
pnpm askx skills scan --platform codex --platform claude --json
pnpm askx skills scan --platform team-agent
pnpm askx skills link --platform claude
# 仅在确认需要替换其他工具创建的软链时显式接管
pnpm askx skills link --platform claude --takeover-external-link
pnpm askx skills unlink --platform claude
pnpm askx skills history list
pnpm askx skills rollback <receipt-id>
pnpm askx skills backups list
pnpm askx skills backups restore <backup-version>
pnpm askx skills backups remove <backup-version>
pnpm askx skills stats
pnpm askx skills usage record my-skill
pnpm askx skills manager repair
pnpm askx ui
pnpm askx ui token
pnpm askx bridge service status --json
pnpm askx bridge config show --json
pnpm askx bridge work-time show --json
# 写操作需要显式确认
pnpm askx bridge work-time set --mode windows --window 09:00-19:00 --yes
pnpm askx bridge work-time set --mode always --yes
pnpm askx bridge service start --yes
pnpm askx bridge service stop --yes
pnpm askx bridge service restart --yes
pnpm askx bridge service update --yes
```

桥接服务是与 Skills 平行的独立模块。默认工作时间为 `Asia/Shanghai` 的 `09:00-19:00`，窗口外停止 Feishu/Codex runtime；可以通过 `--window` 重复传入多个窗口，或使用 `--mode always` 全天运行。`askx ui start` 启动的本地 Web 工作台提供 `/bridge` 控制页，CLI 与 Web 共用 `~/.askx/config.json` 的 revision、锁和配置 schema。

项目与会话使用 Codex App Server 的实验性项目 API（`project/list`、`project/create`、`project/read`），需要支持这些 API 的 Codex 版本。thread 列表接纳协议来源为 `appServer` 的会话；兼容当前 Codex 将 App Server 会话标为 `vscode` 的行为，仅接纳 originator 为 `askagent_x_bridge_chat` 或 `feishu_codex_bridge` 的桥接会话。项目、thread 列表和历史在桥接停止时仍可读取；新建 thread 和发起 turn 必须处于服务运行状态及工作时间窗口内。项目以现有目录的真实路径为身份，多 root 项目展开为目录选项；不再使用本地项目 registry、cwd 重绑定或默认 workspace。新增项目只登记现有目录，不创建目录、切换分支或修改 Git；创建 thread 必须先明确选择项目，继续旧 thread 始终核验其 Codex 原始 cwd。

Projects and threads use the experimental Codex App Server project APIs (`project/list`, `project/create`, and `project/read`). A compatible Codex version is required. Thread lists accept the `appServer` protocol source. For current Codex versions that label App Server sessions as `vscode`, they also accept sessions whose originator is `askagent_x_bridge_chat` or `feishu_codex_bridge`. Projects, thread lists, and thread history remain readable while the bridge is stopped. Creating threads and starting turns require the running service and an active work window. Existing real directory paths identify projects, with each root exposed separately. There is no local project registry, cwd rebinding, or default workspace. Registering a project does not create directories or change Git state. New threads require an explicit project, and existing threads retain their original Codex cwd.

Feishu 凭据来源可选本机 OpenClaw（`~/.openclaw/openclaw.json`），或自定义凭据并存入本机 Keychain；AskAgent X 配置只保存应用 ID 和凭据引用，不保存 App Secret，也不将其写入日志。群、项目和可选 thread 的多对多关联保存在桥接状态目录的 `relations.json`。配置的管理员通过私聊选择关联；待选操作 15 分钟后过期，重启时丢弃。同一 thread 可由多个群共享上下文；跨群请求按 thread 串行执行，回复仍发送到请求来源群。

Feishu credentials can come from local OpenClaw (`~/.openclaw/openclaw.json`) or custom credentials stored in the local Keychain. AskAgent X configuration stores only the app ID and credential reference; App Secrets are excluded from configuration and logs. Many-to-many associations between groups, projects, and optional threads are stored in `relations.json` under the bridge state directory. The configured administrator selects associations through direct messages. Pending selections expire after 15 minutes and are discarded on restart. Multiple groups can share the context of one thread; requests are serialized per thread, and replies return to the originating group.

## 本地开发

### 启动完整开发环境

在项目根目录执行：

```bash
pnpm dev
```

该命令会先构建 CLI 依赖，再同时启动 CLI 依赖链监听和 Nuxt 热更新服务。开发 Web 固定监听 `127.0.0.1:4242`，默认开发 Token 固定为 `askx-local-dev`。

保持第一个终端运行，在第二个终端获取当前开发登录地址：

```bash
pnpm askx ui token
```

开发服务正常时输出：

```text
快速登录地址: http://127.0.0.1:4242/?token=askx-local-dev
Token: askx-local-dev
```

复制快速登录地址到浏览器即可完成验证；也可以直接打开 [http://127.0.0.1:4242/?token=askx-local-dev](http://127.0.0.1:4242/?token=askx-local-dev)。Token 验证成功后由 HttpOnly Cookie 保持本次浏览器会话。

### 开发环境执行 CLI

`pnpm dev` 保持运行时，在另一个终端通过 `pnpm askx` 调用当前仓库构建出的 CLI：

```bash
pnpm askx doctor
pnpm askx ui token
pnpm askx skills
pnpm askx skills scan
pnpm askx skills status
```

开发模式下无需执行 `pnpm askx ui start`。`ui start/status/stop/restart` 管理的是安装包启动的后台生产服务；Nuxt 开发服务由 `pnpm dev` 或 `pnpm dev:web` 所在的前台终端管理，停止时在该终端按 `Ctrl+C`。

### 只启动 CLI 或 Web

```bash
# 只监听 Core、Adapters、Skills 和 CLI
pnpm dev:cli

# 只启动 Nuxt Web，固定使用 4242 和 askx-local-dev
pnpm dev:web
```

首次进入仓库或 CLI 依赖发生变化时，优先使用 `pnpm dev`。如果只执行 `pnpm dev:web`，需要确保 CLI 已经构建过，之后才能在另一终端运行 `pnpm askx ui token`。

### 自定义开发 Token

默认联调不需要修改 Token。确需临时指定时，不使用预设的 `pnpm dev:web` 脚本，改为直接启动 Nuxt：

```bash
NUXT_ASKX_SESSION_TOKEN=my-local-token \
pnpm --filter @askx/web exec nuxt dev --host 127.0.0.1 --port 4242
```

此时快速登录地址为 `http://127.0.0.1:4242/?token=my-local-token`。当前 `pnpm askx ui token` 只自动识别默认开发 Token `askx-local-dev`，自定义 Token 由启动者自行保存和使用。

### 无需 Token 的组件 Demo

UI Demo 支持 `http://127.0.0.1:4242/demo` 和 `http://127.0.0.1:4242/en/demo` 两个 locale 路径，不需要 Token。Demo 内容固定展示中文，不读取本地配置；Nuxt Pages 只提供 `/demo` 单页入口，通过 `?module=` 与 `catalog.ts` 异步加载组件示例。

## 发布前本地安装

生成与正式发布内容一致的本地 tarball：

```bash
pnpm package:pack
```

默认输出 `./dist/npm/askagent-x-26.812.1.tgz`。本地验证和正式发布都使用这个文件。可直接选择一种包管理器全局安装：

```bash
npm install --global ./dist/npm/askagent-x-26.812.1.tgz
pnpm add --global ./dist/npm/askagent-x-26.812.1.tgz
yarn global add ./dist/npm/askagent-x-26.812.1.tgz
bun add --global ./dist/npm/askagent-x-26.812.1.tgz
```

Yarn 命令仅适用于 Yarn Classic。npm、pnpm 或 Yarn Classic 允许生命周期脚本时会通过 `postinstall` 自动启动后台 UI；Bun 默认拦截不受信任依赖的生命周期脚本，需执行 `askx ui start`。使用 `askx ui start|status|stop|restart` 管理服务。

卸载必须优先使用：

```bash
askx uninstall
```

它会先停止后台服务，再调用安装时使用的包管理器删除包。直接使用包管理器卸载可能删除源文件但留下仍在运行、继续占用端口的进程，因此必须先执行 `askx ui stop`。禁用安装脚本也会跳过自动启动。

完整的更新、检查和卸载流程见 [发布前本地安装与观察](./docs/npm-local-preview.md)。

本地观察通过后，正式发布同一份已验证产物，不重新打包：

```bash
npm publish ./dist/npm/askagent-x-26.812.1.tgz --access public
```

`askx ui` 只监听 `127.0.0.1`。开发环境固定使用 `4242`；发布版首次启动会选择可用的五位端口并记住，后续 `start/restart` 默认复用该生产端口。记住的端口被占用时会明确提示先停止占用服务，不会静默切换端口。启动时会生成一次性会话 token。打开不带 token 的页面会进入欢迎登录页，可通过 `askx ui token` 获取当前 token；验证成功后使用 HttpOnly Cookie 保存本次会话。

首次进入 `/skills-x` 会通过平铺卡片展示内置 Agent 平台预设（`codex`、`claude`、`cursor`、`antigravity`、`gemini`、`openclaw`、`windsurf`、`cline`、`opencode` 与 `agents` 共享发现目录）及 `~/.askx/platforms.json` 中的用户自定义平台；历史自定义文件夹也会在首次读取 Manifest v4 时无损自动迁移为用户平台。内置目录清单位于 `packages/platform-adapters/catalog/platforms.json`，维护者和用户均可零代码通过配置文件、`askx platforms` 命令或 Web“新增 Agent 平台”弹窗（支持表单填写与 JSON 批量导入）扩展或覆盖平台目录。用户确认接入计划后，AskX 先生成 `~/.askx/skills` 统一源，再按事务级锁（`skills.tx.lock`）逐个接入端备份原目录并建立软链；单个失败会按逆序安全回滚。已接入平台可无损暂停（隐藏为 `.askx-<platformId>-skills-link` 并放回原目录）、恢复或移除绑定；macOS/Linux 使用目录软链，原生 Windows 使用目录 junction。

CLI 提供相同的声明式注册、计划与授权链路：`askx platforms list|add|edit|remove|reset|import` 管理用户扩展平台；`askx skills scan` 在交互 TTY 下执行完整扫描向导或定向导入，在非 TTY 或 `--json` 下仅执行只读扫描而不阻塞等待；`askx skills link` / `unlink` 统一管理已注册接入端的整目录软链。导入根目录第一层的 `local/` 子目录默认映射为本地专属 Skill，已有 Skill 可通过 `askx skills scope <name> --local|--shared` 或 Web 在两种范围间安全迁移。

AskX 首次保存 Skills 配置时会显式安装内置受保护系统 Skill `askx-skill-manager`（Web 端仅提供只读预览，禁止在线改写系统文件）。版本管理状态在 Web 统计页中逐项配置，默认不改造普通 Skill；usage 只在用户明确执行 `askx skills usage record` 后写入本地 Registry，不监听平台、不后台采集、不上传。

```bash
# 零代码新增并接入自定义 Agent 平台
pnpm askx platforms add --name "Team Agent" --dir ~/team-agent/skills --yes

# 从 Claude Code 和自定义平台定向扫描并选择要导入的 Skill
pnpm askx skills scan --platform claude --platform team-agent

# 将 Claude Code 的整个 Skills 目录绑定到统一源
pnpm askx skills link --platform claude

# 无损停用 Claude Code 软链并恢复接入前目录
pnpm askx skills unlink --platform claude

# 自动化环境输出只读扫描 JSON
pnpm askx skills scan --platform claude --json

# 查看本地版本、usage 与同步目标统计
pnpm askx skills stats

# 将已有共享 Skill 改为本地专属，或恢复为共享
pnpm askx skills scope my-skill --local
pnpm askx skills scope my-skill --shared
```

AskX 内部状态写入 `~/.askx/config.json`，并使用 revision、原子写入和文件锁避免并发覆盖。语言和主题属于 Web 界面设置，只通过 Web 修改；CLI 不提供通用设置命令。

## Workspace

```text
packages/
├── core/                 # 安全契约、计划签名、配置与模块注册
├── platform-adapters/    # 两层声明式 Agent 平台注册表与只读检测
├── modules/skills/       # Skills 拓扑扫描与模块入口
├── modules/feishu-bridge/ # Feishu/Codex 桥接、工作时间与服务生命周期
├── cli/                  # Commander + Ink 命令行
└── web/                  # Nuxt 4 + shadcn-vue + Tailwind CSS v4 本地界面
```
