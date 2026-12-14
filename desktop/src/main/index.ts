import { app, powerMonitor, session } from 'electron'
import { join } from 'node:path'
import { CHANNEL, type WindowKind } from '../shared/ipc'
import { loadConfig } from './config/env'
import { EventHub } from './hub/events'
import { registerHandlers } from './ipc/handlers'
import { Logger } from './log/logger'
import { ModelPreparer } from './models/prepare'
import { SettingsStore } from './settings/app-settings'
import { packUrl } from './pack/path'
import { handlePackProtocol, registerPackScheme } from './pack/protocol'
import { Store } from './state/store'
import { createTray } from './system/tray'
import { engineLaunch, modelsDir, modelsLaunch } from './supervisor/engine'
import { ProcessSupervisor } from './supervisor/process'
import { WindowManager } from './windows/manager'

const ALL: WindowKind[] = ['app', 'overlay', 'call', 'ringing']
const CONVERSATION: WindowKind[] = ['app', 'overlay', 'call']

const config = loadConfig(process.env, {
  appData: app.getPath('appData'),
  localAppData: process.env.LOCALAPPDATA ?? app.getPath('appData'),
  appPath: app.getAppPath(),
  resources: process.resourcesPath,
  packaged: app.isPackaged,
})
// Electron 자체 캐시와 엔진 데이터를 나눈다. 단일 인스턴스 잠금도 이 경로를 따른다.
app.setPath('userData', join(config.userData, 'shell'))
registerPackScheme()

if (!app.requestSingleInstanceLock()) app.quit()
else void main()

async function main(): Promise<void> {
  const windows = new WindowManager()
  app.on('second-instance', () => windows.open('app'))
  app.on('window-all-closed', () => {}) // 트레이에 남는다.
  await app.whenReady()

  const logger = new Logger(config.logs)
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permission === 'clipboard-sanitized-write'))
  handlePackProtocol(config.packDir)

  const paths = { python: config.python, source: config.engineSource, dataDir: join(config.userData, 'engine') }
  const supervisor = new ProcessSupervisor({
    launch: () => engineLaunch(paths, config.responder, app.getVersion()),
    onStderr: (line) => logger.engineStderr(line),
  })
  supervisor.on('status', (status) => logger.info('engine.phase', { phase: status.phase, detail: status.detail }))

  const store = new Store((patch) => windows.send(ALL, CHANNEL.statePatch, patch))
  const settings = new SettingsStore(join(config.userData, 'app-settings.json'))
  const hub = new EventHub(supervisor, store, {
    events: (events) => windows.send(CONVERSATION, CHANNEL.convEvents, events),
    delta: (delta) => windows.send(CONVERSATION, CHANNEL.convDelta, delta),
    watching: () => windows.get('app')?.isFocused() ?? false,
  })
  hub.setAvailability({ dnd: settings.current.doNotDisturb })
  powerMonitor.on('lock-screen', () => hub.setAvailability({ locked: true }))
  powerMonitor.on('unlock-screen', () => hub.setAvailability({ locked: false }))
  const models = new ModelPreparer({
    dir: modelsDir(paths),
    launch: () => modelsLaunch(paths),
    publish: (state) => {
      store.replace('models', state)
      if (state.phase !== 'preparing' || state.done === undefined) logger.info('models.phase', { phase: state.phase, code: state.code })
    },
    onStderr: (line) => logger.engineStderr(line),
  })
  registerHandlers({
    windows, store, hub, models, settings,
    overlayConfig: { modelUrl: config.packDir && config.model ? packUrl(config.model) : null },
  })

  let quitting = false
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    windows.quitting = true
    hub.close()
    void Promise.all([models.cancel(), supervisor.stop()]).finally(() => {
      logger.info('app.exit')
      app.exit(0)
    })
  })

  const tray = createTray(windows, () => app.quit())
  app.on('will-quit', () => tray.destroy())

  windows.open('app') // 엔진 준비를 기다리지 않고 화면부터 연다.
  for (const name of config.openWindows) if ((ALL as string[]).includes(name)) windows.open(name as WindowKind)
  supervisor.start()
}
