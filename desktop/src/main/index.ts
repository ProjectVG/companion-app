import { app, dialog, globalShortcut, Menu, nativeTheme, net, Notification, powerMonitor, safeStorage, screen, session, shell } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHANNEL, type WindowKind } from '../shared/ipc'
import { APP_ID, INSTALL_GUID } from '../shared/install'
import { fillName, DEFAULT_APP_NAME } from '../shared/names'
import type { CallPrefs } from '../shared/call'
import { CallController } from './call/controller'
import { loadConfig } from './config/env'
import { Feed } from './feed/feed'
import { EventHub } from './hub/events'
import { registerHandlers } from './ipc/handlers'
import { Logger } from './log/logger'
import { ModelPreparer, modelsReady } from './models/prepare'
import { Notifier } from './notify/notifier'
import { loadPhotos } from './pack/photos'
import { readCharacter } from './pack/character'
import { presenceLine } from '../shared/engine-types'
import { overlayMenu } from './overlay/menu'
import { OverlayController } from './overlay/controller'
import { loadPack, type LoadedPack } from './pack/loader'
import { handlePackProtocol, registerPackScheme } from './pack/protocol'
import { SettingsStore } from './settings/app-settings'
import { SecretStore } from './settings/secrets'
import { Store } from './state/store'
import { loadScenes } from './pack/scenes'
import { exportDiagnostics } from './study/diagnostics'
import { voiceLaunch } from './supervisor/voice'
import { VoiceService } from './voice/service'
import { Study } from './study/study'
import { engineLaunch, modelsDir, modelsLaunch, type Responder } from './supervisor/engine'
import { cleanupOrphan, recordEngine } from './supervisor/orphan'
import { ProcessSupervisor } from './supervisor/process'
import { fullscreenDetector } from './system/fullscreen'
import { shortcutName } from './system/registry'
import { syncShortcuts } from './system/shortcuts'
import { windowProbe } from './system/windows'
import { createTray } from './system/tray'
import { Visit } from './visit/visit'
import { WindowManager, testDisplay } from './windows/manager'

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
app.setAppUserModelId(APP_ID)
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
  // 마이크는 통화 창에만 준다. 카메라는 어디에도 주지 않는다.
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const types = (details as { mediaTypes?: string[] }).mediaTypes
    callback(permission === 'clipboard-sanitized-write'
      || (permission === 'media' && ['call', 'overlay'].includes(windows.kindOf(contents) ?? '') && !!types?.length
        && types.every((type) => type === 'audio')))
  })

  const paths = { python: config.python, source: config.engineSource, dataDir: join(config.userData, 'engine') }
  const settings = new SettingsStore(join(config.userData, 'app-settings.json'))
  const secrets = new SecretStore(join(config.userData, 'secrets.bin'), safeStorage)

  const character = readCharacter(config.engineSource, process.env.COMPANION_CHARACTER)
  const names = () => ({
    app: settings.current.appName ?? DEFAULT_APP_NAME,
    character: settings.current.characterName || character.name,
  })

  // 팩(읽기 전용). 서재에서 고른 폴더가 우선이고, 없으면 개발용 환경 변수.
  let pack: LoadedPack | null = null
  const packDir = (): string | null => settings.current.packDir || config.packDir
  handlePackProtocol(packDir)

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
    launch: () => engineLaunch(paths, responder, app.getVersion(), packDir(), config.features),
    onStderr: (line) => logger.engineStderr(line),
    onProcess: (info) => recordEngine(pidFile, info),
    onForcedStop: (path, pid) => logger.warn('engine.stop.forced', { path, pid }),
    onStartDelay: (info) => logger.warn('engine.start.delayed', info),
  })
  supervisor.on('status', (status) => logger.info('engine.phase', { phase: status.phase, detail: status.detail }))

  let reconnectWanted = false
  let reconnecting = false
  let enginePackStale = false
  /** 답하는 중이면 끝난 뒤에 다시 띄운다. */
  async function reconnect(): Promise<void> {
    reconnectWanted = true
    if (reconnecting || quitting || store.current.conversation.typing) return
    reconnecting = true
    try {
      while (reconnectWanted && !quitting) {
        reconnectWanted = false
        const next = await chooseResponder()
        if (!enginePackStale && JSON.stringify(next) === JSON.stringify(responder)) continue
        await supervisor.stop()
        // 멈춘 뒤에 바꾼다. 멈추지 못했으면 다음 요청에서 다시 시도한다.
        responder = next
        enginePackStale = false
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

  // 시험 화면 규칙(COMPANION_TEST_DISPLAY)에서는 사용자의 전체 화면·자리 비움·조용한 시간이 시험을 막지 않게 끈다.
  const detectFullscreen = testDisplay() ? () => false : fullscreenDetector()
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
    // 오버레이가 보이면 말풍선이 먼저다(사용자 흐름 7절).
    watching: () => watching() || overlay.visible,
    // 알리기 직전에 한 번 더 묻는다. 5초 주기 확인 사이에 전체 화면이 될 수 있다.
    blocked: () => locked || detectFullscreen() || settings.current.doNotDisturb,
    enabled: () => settings.current.onboarded,
    name: () => names().character,
    preview: () => settings.current.notificationPreview,
    lastNotified: () => settings.current.notifiedAt,
    remember: (at) => settings.update({ notifiedAt: at }),
  })

  store.replace('features', config.features)
  const seenAtStart = Date.parse(settings.current.notifiedAt) || Date.now()
  const hub: EventHub = new EventHub(supervisor, store, {
    events: (events) => {
      windows.send(CONVERSATION, CHANNEL.convEvents, events)
      overlay.onEvents(events)
      calls.onEvents(events)
      notifier.accept(events)
      if (config.features.feed) feed.accept(events)
    },
    delta: (delta) => windows.send(CONVERSATION, CHANNEL.convDelta, delta),
    watching,
  }, {}, () => seenAtStart)

  const feed: Feed = new Feed({
    hub, settings, store, watching,
    get packDir() { return packDir() },
    characterName: () => names().character,
    blocked: () => locked || detectFullscreen() || settings.current.doNotDisturb,
    notify: () => {
      if (!Notification.isSupported()) return
      const notification = new Notification({ title: names().character, body: '새 글이 올라왔어요' })
      notification.on('click', () => windows.open('app'))
      notification.show()
    },
  })
  store.update('feed', { unlockSeen: settings.current.feedUnlockSeen })

  /** 전체 화면·잠금·방해 금지면 오버레이를 내려 두고 풀리면 다시 올린다. */
  function syncOverlay(): void {
    // 통화 중에는 캐릭터가 통화 창에 있다.
    overlay.setSuppressed(locked || fullscreen || settings.current.doNotDisturb)
    overlay.setAppWatching(watching())
  }

  function reloadPack(): void {
    const dir = packDir()
    const rev = store.current.pack.rev + 1
    const { photos, invalid } = loadPhotos(dir, names().character)
    if (invalid) logger.warn('pack.photos.invalid')
    if (!dir) {
      pack = null
      store.replace('pack', { status: 'none', dir: '', rev, photos })
    } else {
      const result = loadPack(dir, { model: settings.current.packDir ? null : config.model })
      pack = result.ok ? result.pack : null
      if (!result.ok) logger.warn('pack.invalid', { detail: result.detail })
      store.replace('pack', result.ok
        ? { status: 'ok', dir, rev, photos, name: fillName(result.pack.name, names().character), version: result.pack.version, rights: result.pack.rights,
          hasVoice: !!result.pack.voice, outfits: Object.keys(result.pack.avatarMap.outfits) }
        : { status: 'invalid', dir, rev, photos, detail: result.detail })
    }
  }

  const voice = new VoiceService({
    launch: async () => {
      const current = settings.current
      const fake = config.voice.engine === 'fake'
      if (!fake && !current.voiceEnabled) return { missing: 'disabled' }
      const python = fake ? config.python : config.voice.python || current.voicePython
      const modelDir = pack?.voice?.modelDir || current.voiceModelDir || null
      const speaker = pack?.voice?.speaker || current.voiceSpeaker || undefined
      const refAudio = pack?.voice?.refAudio
      if (!python || (!fake && (!modelDir || (!speaker && !refAudio)))) return { missing: 'not_configured' }
      const openaiKey = current.sttEngine === 'openai' ? await secrets.load() : null
      return { spec: voiceLaunch({ python, source: config.voice.source,
        extraPath: config.voice.extraPath || current.voiceExtraPath, engine: config.voice.engine, modelDir, speaker,
        language: pack?.voice?.language, refAudio, refText: pack?.voice?.ref_text,
        sttEngine: current.sttEngine, openaiKey,
        sttModelDir: config.voice.sttModelDir || current.sttModelDir, sttComputeType: current.sttComputeType }) }
    },
    publish: (state) => {
      store.replace('voice', state)
      calls.refresh()
      hub.setAvailability({ voice_ready: calls.state.blocked === '' })
    },
    // 캐릭터가 전화할 수 있게 해 두었으면 내리지 않는다.
    keepAlive: () => overlay.isOpen || calls.state.phase !== 'idle' || callsAllowed,
    log: (event, detail) => logger.info(event, detail),
  })

  const overlay: OverlayController = new OverlayController({
    create: (bounds, alwaysOnTop) => {
      const window = windows.open('overlay')
      window.setBounds(bounds)
      window.setFocusable(false)
      window.setAlwaysOnTop(alwaysOnTop)
      window.setSkipTaskbar(true)
      window.once('closed', () => overlay.closed())
      return {
        setBounds: (next) => window.setBounds(next),
        getBounds: () => window.getBounds(),
        show: () => window.showInactive(),
        hide: () => window.hide(),
        close: () => {
          window.removeAllListeners('closed')
          windows.forget('overlay')
          window.destroy()
        },
        reload: () => window.webContents.reload(),
        setAlwaysOnTop: (on) => window.setAlwaysOnTop(on),
        // 평소에는 포커스를 가져가지 않아 다른 창의 타자가 새지 않는다(DESK-09).
        setTyping: (typing) => {
          window.setFocusable(typing)
          window.setSkipTaskbar(true)
          if (typing) window.focus()
          else window.blur()
        },
      }
    },
    areas: () => {
      const primary = screen.getPrimaryDisplay()
      return [primary, ...screen.getAllDisplays().filter((display) => display.id !== primary.id)].map((d) => d.workArea)
    },
    areaAt: (point) => screen.getDisplayNearestPoint(point).workArea,
    // 시험용(COMPANION_FAKE_CURSOR=1): 실제 커서를 건드리지 않고 globalThis.__fakeCursor로 좌표를 넣는다.
    cursor: () => (process.env.COMPANION_FAKE_CURSOR === '1' ? (globalThis as { __fakeCursor?: { x: number; y: number } }).__fakeCursor : undefined)
      ?? screen.getCursorScreenPoint(),
    // 다른 프로그램의 창 위(O3). 좌표는 물리 픽셀로 오므로 DIP로 바꾼다.
    windows: windowProbe({ toDip: (rect) => screen.screenToDipRect(null, rect) }),
    sendCursor: (cursor) => windows.send(['overlay'], CHANNEL.overlayCursor, cursor),
    store, settings, hub,
    opened: () => void voice.ensure(),
  })

  let callsAllowed = false
  /** 엔진 설정 중 메인이 쓰는 값(전화 허용, 캐릭터 이름 사본)을 다시 읽는다. */
  async function refreshEngineSettings(): Promise<void> {
    const result = await hub.control({ type: 'settings.get' }, 'settings.state')
    if (!result.ok) return
    callsAllowed = (result.data.calls as { enabled: boolean }).enabled
    if (callsAllowed) void voice.ensure()
    const { name } = result.data.character as { name: string }
    if (name !== settings.current.characterName) {
      settings.update({ characterName: name })
      // 팩 문구(사진 설명·장면·팩 이름)의 이름 표식을 새 이름으로 다시 채운다.
      reloadPack()
      feed.reloadPhotos()
    }
    await appChanged()
  }

  const callPrefs = (): CallPrefs => {
    const current = settings.current
    return { micId: current.callMicId, headphones: current.callHeadphones, talkMode: current.callTalkMode,
      subtitles: current.callSubtitles, ringSound: current.callRingSound }
  }
  const saveCallPrefs = (change: Partial<CallPrefs>) => {
    settings.update({
      ...(change.micId === undefined ? {} : { callMicId: change.micId }),
      ...(change.headphones === undefined ? {} : { callHeadphones: change.headphones }),
      ...(change.talkMode === undefined ? {} : { callTalkMode: change.talkMode }),
      ...(change.subtitles === undefined ? {} : { callSubtitles: change.subtitles }),
      ...(change.ringSound === undefined ? {} : { callRingSound: change.ringSound }),
    })
    calls.refresh()
  }

  const closeWindow = (kind: WindowKind) => {
    const window = windows.get(kind)
    if (!window) return
    windows.forget(kind)
    window.removeAllListeners('closed')
    window.destroy()
  }
  const calls: CallController = new CallController({
    videoAllowed: config.features.video,
    control: (request, expected) => hub.control(request, expected),
    publish: (state) => store.replace('call', state),
    voice: () => voice.current,
    sttKeyMissing: () => settings.current.sttEngine === 'openai' && !secrets.exists,
    ensureVoice: () => void voice.ensure(),
    stopVoice: (sessionId) => {
      void voice.cancel()
      void voice.closeListen(sessionId)
    },
    prefs: callPrefs,
    windows: {
      openCall: () => {
        const created = !windows.get('call')
        const window = windows.open('call')
        // 창을 닫으면 끊는다.
        if (created) window.once('closed', () => void calls.hangup())
      },
      closeCall: () => closeWindow('call'),
      openRinging: () => void windows.open('ringing'),
      closeRinging: () => closeWindow('ringing'),
    },
    changed: () => syncOverlay(),
  })

  /** 설치본에서만 바로가기 이름을 앱 이름에 맞춘다(시작할 때와 앱 이름을 바꿀 때). */
  let shortcutWanted = ''
  function syncShortcutName(): void {
    const wanted = names().app
    if (!app.isPackaged || wanted === shortcutWanted) return
    shortcutWanted = wanted
    try {
      const registry = shortcutName(INSTALL_GUID)
      const result = syncShortcuts(wanted, {
        folders: [join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs'), app.getPath('desktop')],
        exe: process.execPath,
        read: registry.read,
        write: registry.write,
        target: (path) => shell.readShortcutLink(path).target,
      })
      // 사용자가 지은 이름은 로그에 남기지 않는다.
      if (result === 'conflict' || result === 'failed') logger.warn('shortcut.rename.failed', { detail: result })
    } catch (error) {
      logger.warn('shortcut.rename.failed', { detail: error instanceof Error ? error.name : 'unknown' })
    }
  }

  async function appChanged(): Promise<void> {
    const current = settings.current
    syncShortcutName()
    nativeTheme.themeSource = current.theme
    store.replace('app', {
      appName: names().app, characterName: names().character, lines: character.lines,
      onboarded: current.onboarded, hasKey: secrets.exists, model: current.model,
      notificationPreview: current.notificationPreview, doNotDisturb: current.doNotDisturb, theme: current.theme,
      version: app.getVersion(), openChat, feedNotification: current.feedNotification,
      voiceEnabled: current.voiceEnabled, voicePython: current.voicePython, voiceExtraPath: current.voiceExtraPath,
      voiceModelDir: current.voiceModelDir, voiceSpeaker: current.voiceSpeaker,
      sttEngine: current.sttEngine, sttModelDir: current.sttModelDir, sttComputeType: current.sttComputeType,
    })
    overlay.applySettings()
    syncOverlay()
    void voice.ensure()
    hub.setAvailability({ dnd: current.doNotDisturb })
    tray?.refresh(store.current.conversation.unread)
    notifier.flush()
  }

  const setLocked = (value: boolean) => {
    locked = value
    hub.setAvailability({ locked })
    syncOverlay()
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
    syncOverlay()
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
    endSessions: async () => {
      await calls.hangup()
      if (overlay.isOpen) overlay.hide()
      await overlay.end()
    },
    packChanged: () => {
      reloadPack()
      overlay.packChanged()
      feed.reloadPhotos()
      // 엔진은 띄울 때 받은 팩의 사진·글을 쓰므로 다시 띄운다.
      enginePackStale = true
      void reconnect()
      void voice.ensure()
    },
    choosePath: async (kind) => {
      const options = { properties: [kind === 'file' ? 'openFile' as const : 'openDirectory' as const] }
      const window = windows.get('app')
      const result = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options))
      return result.canceled ? null : result.filePaths[0] ?? null
    },
    reconnect: () => void reconnect(),
    saveJson: async (name, data) => {
      const target = await askSavePath(name)
      if (target) writeFileSync(target, JSON.stringify(data, null, 2), 'utf8')
      return !!target
    },
    saveDiagnostics: async () => {
      const target = await askSavePath(`companion-diagnostics-${new Date().toISOString().slice(0, 10)}.zip`)
      if (!target) return false
      await exportDiagnostics(target, {
        logs: config.logs, settings: settings.current,
        info: { app: app.getVersion(), electron: process.versions.electron, os: process.getSystemVersion(),
          engine: store.current.engine.phase, metrics: await hub.metrics() },
      })
      return true
    },
    openReleases: () => shell.openExternal('https://github.com/ProjectVG/companion-app/releases'),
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

  const visit = new Visit(hub, () => ({
    ...loadScenes(packDir(), 'default', (detail) => logger.warn('pack.invalid', { detail }), names().character),
    avatar: pack?.modelUrl ? { modelUrl: pack.modelUrl, avatarMap: pack.avatarMap } : null,
  }), () => names().character)

  registerHandlers({
    restartEngine: () => supervisor.start(),
    windows, store, hub, models, settings, study, visit, feed, seen: () => notifier.seen(), overlay, voice,
    features: config.features, calls, callPrefs: saveCallPrefs,
    engineSettingsChanged: () => void refreshEngineSettings(),
    overlayConfig: () => ({ modelUrl: pack?.modelUrl ?? null, avatarMap: pack?.avatarMap ?? null }),
    openApp: () => {
      openChat += 1
      void appChanged()
      windows.open('app')
    },
    overlayMenu: () => Menu.buildFromTemplate(overlayMenu({
      activity: store.current.overlay.activity, voiceEnabled: settings.current.voiceEnabled,
      perch: store.current.overlay.perch, dock: store.current.overlay.dock,
      actions: {
        input: () => overlay.requestInput(),
        perchFront: () => void overlay.perchOnFront(),
        stepDown: () => overlay.stepDown(),
        toggleDock: () => overlay.toggleDock(),
        activity: (kind, minutes) => void overlay.activity(kind, minutes),
        voice: (on) => {
          settings.update({ voiceEnabled: on })
          void appChanged()
        },
        resetScale: () => {
          overlay.setScale(1)
          settings.update({ overlayScale: 1 })
        },
        hide: () => overlay.hide(),
        leave: () => overlay.leave('bye'),
      },
    })).popup({ window: windows.get('overlay') }),
  })

  app.on('browser-window-focus', () => overlay.setAppWatching(watching()))
  app.on('browser-window-blur', () => overlay.setAppWatching(watching()))
  screen.on('display-metrics-changed', () => overlay.reposition())
  screen.on('display-removed', () => overlay.reposition())
  screen.on('display-added', () => overlay.reposition())

  // 다른 프로그램과 겹치면 등록이 실패한다. 조용히 넘기지 않고 알린다.
  const shortcuts: [string, () => void][] = [
    ['Control+Alt+S', () => overlay.toggle()],
    ['Control+Alt+H', () => (overlay.isOpen ? overlay.hide() : overlay.open({ greet: false }))],
    ['Control+Alt+Space', () => overlay.requestInput()],
  ]
  // 같이 있기를 감추면 단축키도 잡지 않는다(다른 프로그램이 쓸 수 있게).
  for (const [accelerator, run] of config.features.together ? shortcuts : []) {
    if (!globalShortcut.register(accelerator, run)) logger.warn('shortcut.taken', { accelerator })
  }
  app.on('will-quit', () => globalShortcut.unregisterAll())
  supervisor.on('status', (status) => {
    if (status.phase === 'ready') {
      overlay.engineReady()
      void refreshEngineSettings()
    }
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
    const stopped = Promise.all([models.cancel(), voice.close(), overlay.end().then(() => supervisor.stop())])
    void Promise.race([stopped, deadline]).finally(() => {
      clearTimeout(timer)
      logger.info('app.exit')
      app.exit(0)
    })
  })

  const icon = app.isPackaged ? join(process.resourcesPath, 'icon.ico') : join(app.getAppPath(), 'build-resources', 'icon.ico')
  tray = createTray(windows, icon, {
    appName: () => names().app,
    presence: () => presenceLine(store.current.presence.current),
    ...(config.features.together ? { toggleOverlay: () => overlay.toggle() } : {}),
    voiceEnabled: () => settings.current.voiceEnabled,
    setVoice: (on) => {
      settings.update({ voiceEnabled: on })
      void appChanged()
    },
    dnd: () => settings.current.doNotDisturb,
    setDnd: (on) => {
      settings.update({ doNotDisturb: on })
      void appChanged()
    },
    quit: () => app.quit(),
  })
  app.on('will-quit', () => tray?.tray.destroy())
  reloadPack()
  await appChanged() // 음성 서버도 여기서 뒤에서 미리 올린다(R0 결정 6).

  windows.open('app') // 엔진 준비를 기다리지 않고 화면부터 연다.
  for (const name of config.openWindows) {
    if (name === 'overlay') {
      if (config.features.together) overlay.open({ greet: false })
    }
    else if ((ALL as string[]).includes(name)) windows.open(name as WindowKind)
  }
  supervisor.start()
}
