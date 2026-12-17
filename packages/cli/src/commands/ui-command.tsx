import { readUiSession, startUi, stopUi } from '@askx/web/server'
import { Command } from 'commander'
import type { CliRuntime } from '../cli-context.js'
import { t } from '../cli-i18n.js'
import { terminalUrl } from '../terminal-link.js'
import { resolveUiTokenServicePreference } from '../ui-token-mode.js'
import { NoticeView, renderInteractive, renderStatic } from '../ui/common-views.js'
import { UiView } from '../ui/skills-views.js'

/**
 * 解析 CLI UI 端口参数。
 * @param port 命令行传入的端口字符串。
 * @param runtime CLI 运行时依赖。
 * @returns 有效端口号或 undefined。
 */
function parseUiPort(port: string | undefined, runtime: CliRuntime): number | undefined {
  const parsedPort = port === undefined ? undefined : Number.parseInt(port, 10)
  if (port !== undefined && (!Number.isInteger(parsedPort) || parsedPort! < 1 || parsedPort! > 65535)) {
    throw new Error(`${t(runtime.locale, 'invalidPort')}: ${port}`)
  }
  return parsedPort
}

/** 启动 UI 服务，并把端口占用转换为稳定的人类或 JSON 输出。 */
async function startUiWithPortFeedback(
  runtime: CliRuntime,
  options: Parameters<typeof startUi>[0],
  json = false,
): Promise<Awaited<ReturnType<typeof startUi>> | null> {
  try {
    return await startUi(options)
  } catch (error) {
    const portError = error as { name?: string; message?: string; port?: number }
    if (portError.name !== 'UiPortInUseError') throw error
    const payload = { error: { code: 'UI_PORT_IN_USE', message: portError.message, port: portError.port } }
    if (json) console.log(JSON.stringify(payload, null, 2))
    else renderStatic(<NoticeView title={t(runtime.locale, 'localUi')} message={portError.message ?? ''} />)
    process.exitCode = 1
    return null
  }
}

/**
 * 注册 `askx ui` 本地管理界面服务控制命令。
 * @param program Commander 根命令实例。
 * @param runtime CLI 运行时依赖。
 */
export function registerUiCommands(program: Command, runtime: CliRuntime): void {
  const { locale } = runtime
  const ui = program
    .command('ui')
    .description(t(locale, 'uiDescription'))
    .option('-p, --port <port>', t(locale, 'portDescription'))

  ui.action(async ({ port }: { port?: string }) => {
    const activeSession = await readUiSession()
    if (activeSession) {
      renderStatic(<NoticeView title={t(locale, 'localUi')} message={`${t(locale, 'uiAlreadyRunning')}: http://127.0.0.1:${activeSession.port}`} />)
      return
    }
    const parsedPort = parseUiPort(port, runtime)
    const server = await startUiWithPortFeedback(runtime, parsedPort === undefined ? {} : { port: parsedPort })
    if (!server) return
    const ink = renderInteractive(<UiView url={server.url} locale={locale} />)
    const close = async () => {
      ink.unmount()
      await server.close()
      process.exit(0)
    }
    process.once('SIGINT', close)
    process.once('SIGTERM', close)
  })

  ui
    .command('start')
    .description(t(locale, 'uiStartDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .addHelpText('after', `\n  -p, --port <port>  ${t(locale, 'portDescription')}`)
    .action(async ({ json }: { json?: boolean }, command: Command) => {
      const { port } = command.parent?.opts() as { port?: string }
      const activeSession = await readUiSession()
      if (activeSession) {
        const result = { running: true, pid: activeSession.pid, port: activeSession.port, url: `http://127.0.0.1:${activeSession.port}` }
        console.log(json ? JSON.stringify(result, null, 2) : `${t(locale, 'uiAlreadyRunning')}: ${terminalUrl(result.url)}`)
        return
      }
      const parsedPort = parseUiPort(port, runtime)
      const server = await startUiWithPortFeedback(runtime, { ...(parsedPort === undefined ? {} : { port: parsedPort }), detached: true }, Boolean(json))
      if (!server) return
      const session = await readUiSession()
      const result = { running: true, pid: session?.pid, port: session?.port, url: server.url }
      console.log(json ? JSON.stringify(result, null, 2) : `${t(locale, 'uiStarted')}: ${terminalUrl(server.url)}`)
    })

  ui
    .command('stop')
    .description(t(locale, 'uiStopDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .action(async ({ json }: { json?: boolean }) => {
      const stopped = await stopUi()
      console.log(json ? JSON.stringify({ stopped }, null, 2) : t(locale, stopped ? 'uiStopped' : 'uiNotRunning'))
    })

  ui
    .command('status')
    .description(t(locale, 'uiStatusDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .action(async ({ json }: { json?: boolean }) => {
      const session = await readUiSession()
      const result = session
        ? { running: true, pid: session.pid, port: session.port, url: `http://127.0.0.1:${session.port}`, createdAt: session.createdAt }
        : { running: false }
      console.log(json ? JSON.stringify(result, null, 2) : session ? `${t(locale, 'uiRunning')}: ${terminalUrl(`http://127.0.0.1:${session.port}`)}` : t(locale, 'uiNotRunning'))
    })

  ui
    .command('restart')
    .description(t(locale, 'uiRestartDescription'))
    .option('--json', t(locale, 'jsonDescription'))
    .addHelpText('after', `\n  -p, --port <port>  ${t(locale, 'portDescription')}`)
    .action(async ({ json }: { json?: boolean }, command: Command) => {
      const { port } = command.parent?.opts() as { port?: string }
      const activeSession = await readUiSession()
      await stopUi()
      const parsedPort = parseUiPort(port, runtime)
      const restartPort = parsedPort ?? activeSession?.port
      const server = await startUiWithPortFeedback(runtime, { ...(restartPort === undefined ? {} : { port: restartPort }), detached: true }, Boolean(json))
      if (!server) return
      const session = await readUiSession()
      const result = { running: true, pid: session?.pid, port: session?.port, url: server.url }
      console.log(json ? JSON.stringify(result, null, 2) : `${t(locale, 'uiStarted')}: ${terminalUrl(server.url)}`)
    })

  ui
    .command('token')
    .description(t(locale, 'tokenDescription'))
    .action(async () => {
      const developmentToken = 'askx-local-dev'
      const printDevelopmentToken = async (): Promise<boolean> => {
        try {
          const response = await fetch(`http://127.0.0.1:4242/api/health?token=${developmentToken}`)
          if (response.ok) {
            const quickUrl = `http://127.0.0.1:4242/?token=${developmentToken}`
            console.log(`${t(locale, 'tokenUrl')}: ${terminalUrl(quickUrl)}`)
            console.log(`${t(locale, 'tokenValue')}: ${developmentToken}`)
            return true
          }
        } catch {
          // 开发服务未运行时继续检查安装版后台服务。
        }
        return false
      }

      if (resolveUiTokenServicePreference() === 'development' && await printDevelopmentToken()) return
      const activeSession = await readUiSession()
      if (activeSession) {
        const quickUrl = `http://127.0.0.1:${activeSession.port}/?token=${encodeURIComponent(activeSession.token)}`
        console.log(`${t(locale, 'tokenUrl')}: ${terminalUrl(quickUrl)}`)
        console.log(`${t(locale, 'tokenValue')}: ${activeSession.token}`)
        return
      }
      if (await printDevelopmentToken()) return
      throw new Error(t(locale, 'noToken'))
    })
}
