import { app, dialog, nativeTheme, net, Notification, powerMonitor, safeStorage, session, shell } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHANNEL, type WindowKind } from '../shared/ipc'
import { loadConfig } from './config/env'
import { Feed } from './feed/feed'
import { EventHub } from './hub/events'
import { registerHandlers } from './ipc/handlers'
import { Logger } from './log/logger'
import { ModelPreparer, modelsReady } from './models/prepare'
import { Notifier } from './notify/notifier'
import { packUrl } from './pack/path'
import { loadPhotos } from './pack/photos'
import { presenceLine } from '../shared/engine-types'
import { handlePackProtocol, registerPackScheme } from './pack/protocol'
import { SettingsStore } from './settings/app-settings'
import { SecretStore } from './settings/secrets'
import { Store } from './state/store'
import { exportDiagnostics } from './study/diagnostics'
import { Study } from './study/study'
import { engineLaunch, modelsDir, modelsLaunch, type Responder } from './supervisor/engine'
import { cleanupOrphan, recordEngine } from './supervisor/orphan'
import { ProcessSupervisor } from './supervisor/process'
import { fullscreenDetector } from './system/fullscreen'
import { createTray } from './system/tray'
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
// Windows 알림에 필요한 앱 식별자.
app.setAppUserModelId('com.projectvg.seoha')
registerPackScheme()

if (!app.requestSingleInstanceLock()) app.quit()
else void main()

/** 메인 프로세스가 2초 넘게 멈췄으면 알린다(시작 지연의 원인을 가리기 위해). */
function watchStalls(report: (ms: number) => void): void {
  let last = Date.now()
  setInterval(() => {
    const now = Date.now()
    if (now - last > 3000) report(now - last - 1000)
    last = now
  }, 1000).unref()
}

async function main(): Promise<void> {
  const windows = new WindowManager()
  app.on('second-instance', () => windows.open('app'))
  app.on('window-all-closed', () => {}) // 트레이에 남는다.
  await app.whenReady()

  const logger = new Logger(config.logs)
  logger.info('app.start')
  watchStalls((ms) => logger.warn('main.stall', { ms }))
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permission === 'clipboard-sanitized-write'))
  handlePackProtocol(config.packDir)

  const paths = { python: config.python, source: config.engineSource, dataDir: join(config.userData, 'engine') }
  const settings = new SettingsStore(join(config.userData, 'app-settings.json'))
  const secrets = new SecretStore(join(config.userData, 'secrets.bin'), safeStorage)

  // 화면과 엔진을 띄우기 전에 지난번에 남은 엔진을 정리한다(데이터 폴더 잠금을 풀기 위해).
  const pidFile = join(config.userData, 'engine-process.json')
  const orphan = await cleanupOrphan(pidFile, paths.dataDir)
  if (orphan.found !== 'none') logger.warn('engine.orphan', { ...orphan })

  /** 키·모델·검색 모델이 모두 있어야 실제 모델을 붙인다. */
  async function chooseResponder(): Promise<Responder> {
    if (config.responder !== 'auto') return { kind: config.responder }
    const apiKey = await secrets.load()
    const { model } = settings.current
    return apiKey && model && modelsReady(modelsDir(paths)) ? { kind: 'openai', model, apiKey } : { kind: 'none' }
  }
  let responder = await chooseResponder()

  const supervisor = new ProcessSupervisor({
    launch: () => engineLaunch(paths, responder, app.getVersion(), config.packDir),
    onStderr: (line) => logger.engineStderr(line),
    onProcess: (info) => recordEngine(pidFile, info),
    onForcedStop: (path, pid) => logger.warn('engine.stop.forced', { path, pid }),
    onStartDelay: (info) => logger.warn('engine.start.delayed', info),
  })
  supervisor.on('status', (status) => logger.info('engine.phase', { phase: status.phase, detail: status.detail }))

  let reconnectWanted = false
  let reconnecting = false
  /** 답하는 중이면 끝난 뒤에 다시 띄운다. */
  async function reconnect(): Promise<void> {
    reconnectWanted = true
    if (reconnecting || quitting || store.current.conversation.typing) return
    reconnecting = true
    try {
      while (reconnectWanted && !quitting) {
        reconnectWanted = false
        const next = await chooseResponder()
        if (JSON.stringify(next) === JSON.stringify(responder)) continue
        await supervisor.stop()
        // 멈춘 뒤에 바꾼다. 멈추지 못했으면 다음 요청에서 다시 시도한다.
        responder = next
        if (!quitting) supervisor.start()
      }
    } catch (error) {
      logger.warn('engine.reconnect.failed', { detail: error instanceof Error ? error.name : 'unknown' })
    } finally {
      reconnecting = false
    }
  }

  let tray: ReturnType<typeof createTray> | null = null
  const store: Store = new Store((patch) => {
    windows.send(ALL, CHANNEL.statePatch, patch)
    if (patch.ops.some((op) => op.path === '/presence')) tray?.refresh(store.current.conversation.unread)
    if (patch.ops.some((op) => op.path === '/conversation')) {
      tray?.refresh(store.current.conversation.unread)
      if (reconnectWanted && !store.current.conversation.typing) void reconnect()
    }
  })

  const pack = loadPhotos(config.packDir)
  if (pack.invalid) logger.warn('pack.photos.invalid')
  store.replace('pack', { photos: pack.photos })

  const detectFullscreen = fullscreenDetector()
  let locked = false
  let fullscreen = false
  let online = net.isOnline()
  let openChat = 0
  const watching = () => {
    const window = windows.get('app')
    return !!window && window.isVisible() && window.isFocused()
  }
  const notifier = new Notifier({
    show: (title, body) => {
      if (!Notification.isSupported()) return
      const notification = new Notification({ title, body })
      notification.on('click', () => {
        logger.info('notify.clicked')
        // 서재를 보다 숨긴 창이어도 대화를 보여 준다.
        openChat += 1
        void appChanged()
        windows.open('app')
      })
      notification.on('show', () => logger.info('notify.shown'))
      notification.on('failed', () => logger.warn('notify.failed'))
      notification.show()
    },
    watching,
    // 알리기 직전에 한 번 더 묻는다. 5초 주기 확인 사이에 전체 화면이 될 수 있다.
    blocked: () => locked || detectFullscreen() || settings.current.doNotDisturb,
    enabled: () => settings.current.onboarded,
    preview: () => settings.current.notificationPreview,
    lastNotified: () => settings.current.notifiedAt,
    remember: (at) => settings.update({ notifiedAt: at }),
  })

  const seenAtStart = Date.parse(settings.current.notifiedAt) || Date.now()
  const hub = new EventHub(supervisor, store, {
    events: (events) => {
      windows.send(CONVERSATION, CHANNEL.convEvents, events)
      notifier.accept(events)
      feed.accept(events)
    },
    delta: (delta) => windows.send(CONVERSATION, CHANNEL.convDelta, delta),
    watching,
  }, {}, () => seenAtStart)

  const feed: Feed = new Feed({
    hub, settings, store, packDir: config.packDir, watching,
    blocked: () => locked || detectFullscreen() || settings.current.doNotDisturb,
    notify: () => {
      if (!Notification.isSupported()) return
      const notification = new Notification({ title: '서하', body: '새 글이 올라왔어요' })
      notification.on('click', () => windows.open('app'))
      notification.show()
    },
  })
  store.update('feed', { unlockSeen: settings.current.feedUnlockSeen })

  async function appChanged(): Promise<void> {
    const current = settings.current
    nativeTheme.themeSource = current.theme
    store.replace('app', {
      onboarded: current.onboarded, hasKey: secrets.exists, model: current.model,
      notificationPreview: current.notificationPreview, doNotDisturb: current.doNotDisturb, theme: current.theme,
      version: app.getVersion(), openChat, feedNotification: current.feedNotification,
    })
    hub.setAvailability({ dnd: current.doNotDisturb })
    tray?.refresh(store.current.conversation.unread)
    notifier.flush()
  }

  const setLocked = (value: boolean) => {
    locked = value
    hub.setAvailability({ locked })
    notifier.flush()
  }
  powerMonitor.on('lock-screen', () => setLocked(true))
  powerMonitor.on('unlock-screen', () => setLocked(false))
  const systemPoll = setInterval(() => {
    const connected = net.isOnline()
    if (connected && !online) void hub.networkRestored()
    online = connected
    const next = detectFullscreen()
    if (next === fullscreen) return
    fullscreen = next
    hub.setAvailability({ fullscreen })
    notifier.flush()
  }, 5000)

  const models = new ModelPreparer({
    dir: modelsDir(paths),
    launch: () => modelsLaunch(paths),
    publish: (state) => {
      store.replace('models', state)
      if (state.phase !== 'preparing' || state.done === undefined) logger.info('models.phase', { phase: state.phase, code: state.code })
      if (state.phase === 'ready') void reconnect()
    },
    onStderr: (line) => logger.engineStderr(line),
  })

  const study = new Study({
    hub, settings, secrets,
    appChanged: () => void appChanged(),
    wiped: () => {
      notifier.seen()
      feed.reset()
    },
    reconnect: () => void reconnect(),
    saveJson: async (name, data) => {
      const target = await askSavePath(name)
      if (target) writeFileSync(target, JSON.stringify(data, null, 2), 'utf8')
      return !!target
    },
    saveDiagnostics: async () => {
      const target = await askSavePath(`seoha-diagnostics-${new Date().toISOString().slice(0, 10)}.zip`)
      if (!target) return false
      await exportDiagnostics(target, {
        logs: config.logs, settings: settings.current,
        info: { app: app.getVersion(), electron: process.versions.electron, os: process.getSystemVersion(),
          engine: store.current.engine.phase, metrics: await hub.metrics() },
      })
      return true
    },
    openDataFolder: async () => {
      await shell.openPath(config.userData)
    },
  })
  async function askSavePath(name: string): Promise<string | null> {
    const options = { defaultPath: join(app.getPath('documents'), name) }
    const window = windows.get('app')
    const result = await (window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options))
    return result.canceled ? null : result.filePath
  }

  registerHandlers({
    restartEngine: () => supervisor.start(),
    windows, store, hub, models, settings, study, feed, seen: () => notifier.seen(),
    overlayConfig: { modelUrl: config.packDir && config.model ? packUrl(config.model) : null },
  })

  let quitting = false
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    quitting = true
    windows.quitting = true
    clearInterval(systemPoll)
    hub.close()
    // 무엇이 걸리든 앱은 끝난다. 남은 엔진은 다음 시작에 정리한다.
    let timer: NodeJS.Timeout | undefined
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        logger.warn('app.exit.deadline')
        resolve()
      }, 15_000)
    })
    const stopped = Promise.all([models.cancel(), supervisor.stop()])
    void Promise.race([stopped, deadline]).finally(() => {
      clearTimeout(timer)
      logger.info('app.exit')
      app.exit(0)
    })
  })

  tray = createTray(windows, {
    presence: () => presenceLine(store.current.presence.current),
    dnd: () => settings.current.doNotDisturb,
    setDnd: (on) => {
      settings.update({ doNotDisturb: on })
      void appChanged()
    },
    quit: () => app.quit(),
  })
  app.on('will-quit', () => tray?.tray.destroy())
  await appChanged()

  windows.open('app') // 엔진 준비를 기다리지 않고 화면부터 연다.
  for (const name of config.openWindows) if ((ALL as string[]).includes(name)) windows.open(name as WindowKind)
  supervisor.start()
}
