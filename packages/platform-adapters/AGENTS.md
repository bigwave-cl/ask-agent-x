# @askx/platform-adapters Agent Guide

本文件适用于 `packages/platform-adapters`。同时遵守仓库根目录的 [AGENTS.md](../../AGENTS.md)。

## 职责

- 通过声明式 `catalog/platforms.json` 描述受支持内置 Agent 平台的名称、目录、安装标记与能力。
- 通过 `UserPlatformsStore` 与 `platform-registry` 合并内置目录与 `~/.askx/platforms.json` 用户自定义/覆盖平台。
- 只读检测各平台安装态、Skills 根目录和目录软链能力，并归一化为 `PlatformDescriptor` 与 `PlatformDetection`。

## 边界规则

- 检测必须保持只读：不得创建目录、修改配置、安装程序或修复链接。
- 路径计算接受可注入的 home 和 dataDir 目录，测试和调用方不能被真实用户目录绑死。
- 平台只是带名称、能力声明和已知 Skills 路径的预设目录来源；不得在适配器中实现平台专属的 Skill 内容扫描或同步分支。
- 用户自定义平台禁止外部命令探测；内置命令探测只允许匹配安全字符白名单，严禁通过 Shell 拼接执行。
- 用户目录校验必须阻止根目录、用户主目录及其上级、AskX 数据目录、受保护系统目录及与已有平台互为父子的重叠路径。
- macOS/Linux 使用 POSIX 用户目录和目录软链，原生 Windows 使用 win32 用户目录和目录 junction；新增路径或链接能力必须同时覆盖两类测试。
- 命令探测失败、程序未安装或版本不可识别应返回可解释的检测结果，不因正常缺失而崩溃。
- 不包含 Skills 同步策略、UI 文案或用户授权逻辑；这些分别属于 Module、CLI/Web 和 Core。
- 新增内置平台只需维护 `catalog/platforms.json` 声明，不硬编码新的枚举或分支。

## 验证

```bash
pnpm --filter @askx/platform-adapters build
pnpm --filter @askx/platform-adapters typecheck
pnpm --filter @askx/platform-adapters test
```
