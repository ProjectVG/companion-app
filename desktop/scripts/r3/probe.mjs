// R3 실측: 빌드한 앱을 띄워 같이 있기를 확인한다. 가짜 TTS와 echo 응답기라 모델 호출이 없다.
//   npm run build && node scripts/r3/probe.mjs --pack <팩 폴더> --out <결과 폴더> [--scale 1.25] [--mouse] [--fullscreen]
// --mouse는 커서를 잠깐 옮긴다(누르지 않는다). --fullscreen은 시험용 전체 화면 창을 한 번 누른다. 둘 다 커서를 되돌린다.
// 팩은 읽기만 하고 데이터는 --out에만 쓴다.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron } from 'playwright-core'
import electron from 'electron'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, scale: { type: 'string' },
  mouse: { type: 'boolean' }, fullscreen: { type: 'boolean' } } })
if ((values.mouse || values.fullscreen) && process.env.COMPANION_ALLOW_OS_INPUT !== '1') {
  throw new Error('--mouse/--fullscreen은 OS 마우스·주 화면을 쓴다. 소유자 허락 뒤 COMPANION_ALLOW_OS_INPUT=1로만 실행한다.')
}
const out = resolve(values.out ?? 'r3-out')
const data = join(out, 'data')
rmSync(data, { recursive: true, force: true })
mkdirSync(data, { recursive: true })
writeFileSync(join(data, 'app-settings.json'), JSON.stringify({ onboarded: true }))
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const result = { console: [] }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

const app = await _electron.launch({
  executablePath: electron,
  args: [root, '--mute-audio', ...(values.scale ? [`--force-device-scale-factor=${values.scale}`] : [])],
  cwd: root,
  env: { ...process.env, COMPANION_FEATURES: 'all', COMPANION_CHARACTER: fileURLToPath(new URL('../../../engine/tests/fixtures/characters/seoha.json', import.meta.url)), COMPANION_TEST_DISPLAY: process.env.COMPANION_TEST_DISPLAY ?? 'secondary', COMPANION_USER_DATA: data, COMPANION_RESPONDER: 'echo', COMPANION_VOICE_ENGINE: 'fake',
    COMPANION_PACK_DIR: resolve(values.pack ?? ''), COMPANION_OPEN_WINDOWS: 'overlay' },
})

async function windowOf(name) {
  for (let i = 0; i < 200; i += 1) {
    const page = app.windows().find((candidate) => candidate.url().includes(`/${name}/index.html`))
    if (page) return page
    await sleep(100)
  }
  throw new Error(`no window ${name}`)
}
const overlayInfo = () => app.evaluate(({ BrowserWindow, screen }) => {
  const window = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('/overlay/'))
  return window && { bounds: window.getBounds(), visible: window.isVisible(), focusable: window.isFocusable(),
    onTop: window.isAlwaysOnTop(), workArea: screen.getDisplayMatching(window.getBounds()).workArea }
})

try {
  const main = await windowOf('app')
  const overlay = await windowOf('overlay')
  for (const [name, page] of [['app', main], ['overlay', overlay]]) {
    page.on('console', (message) => result.console.push(`${name} ${message.type()} ${message.text()}`))
    page.on('pageerror', (error) => result.console.push(`${name} pageerror ${error.message}`))
  }
  result.displays = await app.evaluate(({ screen }) => screen.getAllDisplays()
    .map((d) => ({ bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor })))
  await overlay.waitForFunction(() => window.__companionStage, null, { timeout: 60_000 })
  await main.locator('.app[data-connected="true"]').waitFor({ timeout: 30_000 })
  // 기본 앱을 숨겨야 오버레이에 말풍선이 뜬다.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .find((w) => w.webContents.getURL().includes('/app/'))?.hide())
  result.window = await overlayInfo()
  result.stage = await overlay.evaluate(() => ({ size: [innerWidth, innerHeight], dpr: devicePixelRatio,
    loadMs: Math.round(window.__companionStage.loadMs) }))
  await sleep(1500)
  await overlay.screenshot({ path: join(out, 'idle.png'), omitBackground: true })

  // 클릭 판정용: 불투명·투명 좌표.
  const sample = () => overlay.evaluate(async () => {
    const stage = window.__companionStage
    const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const read = async (x, y) => { stage.alphaAt(x, y); await frame(); return stage.alphaAt(x, y) }
    let opaque = null
    let clear = null
    for (let y = innerHeight - 40; y > innerHeight * 0.3; y -= 30) {
      if (!opaque && await read(innerWidth / 2, y) >= 250) opaque = [innerWidth / 2, y]
      if (!clear && await read(12, y) === 0) clear = [12, y]
    }
    return { opaque, clear }
  })
  result.alpha = await sample()

  // 말 걸기: 입력칸을 열고 보낸 뒤 말풍선·입 움직임·포커스를 본다.
  await overlay.locator('canvas').dblclick({ position: { x: result.alpha.opaque[0], y: result.alpha.opaque[1] } })
  await overlay.getByLabel('서하에게 말하기').waitFor()
  result.typing = await overlayInfo()
  await overlay.screenshot({ path: join(out, 'input.png'), omitBackground: true })
  // 소리 조각이 실제로 오는지 센다. 안 오면 입은 음절 흉내(최대 0.6)로만 움직인다.
  await overlay.evaluate(() => { window.__chunks = 0; window.companion.voice.onChunk((c) => { window.__chunks += c.pcm.length }) })
  result.voice = await overlay.evaluate(async () => (await window.companion.state.snapshot()).data.state.voice)
  await overlay.getByLabel('서하에게 말하기').fill('지금 뭐 해? 비가 오는 것 같아.')
  await overlay.getByLabel('서하에게 말하기').press('Enter')
  // 답의 첫 소리 조각이 올 때까지 기다린다(그 전에 뜬 말풍선은 앞의 말일 수 있다).
  await overlay.waitForFunction(() => window.__chunks > 0, null, { timeout: 60_000 })
  await sleep(250)
  const mouths = []
  for (let i = 0; i < 12; i += 1) {
    mouths.push(await overlay.evaluate(() => window.__companionStage.info().mouth))
    await sleep(70)
  }
  result.mouthWhileSpeaking = mouths.map((v) => Math.round(v * 100) / 100)
  result.bubble = await overlay.locator('.bubble p').textContent()
  result.audioBytes = await overlay.evaluate(() => window.__chunks)
  await overlay.screenshot({ path: join(out, 'speaking.png'), omitBackground: true })
  result.afterSend = await overlayInfo()

  if (values.mouse && result.alpha.opaque && result.alpha.clear) {
    const script = join(root, 'scripts', 'r0', 'mouse.ps1')
    const mouse = (...args) => execFileSync('pwsh', ['-NoProfile', '-File', script, ...args.map(String)], { encoding: 'utf8' }).trim()
    const target = await app.evaluate(({ BrowserWindow, screen }, points) => {
      const window = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/overlay/'))
      const bounds = window.getContentBounds()
      const toScreen = ([x, y]) => screen.dipToScreenPoint({ x: Math.round(bounds.x + x), y: Math.round(bounds.y + y) })
      return { hwnd: Number(window.getNativeWindowHandle().readBigUInt64LE()), opaque: toScreen(points.opaque), clear: toScreen(points.clear) }
    }, result.alpha)
    const saved = mouse('get').split(' ')
    result.clickThrough = []
    try {
      for (const name of ['opaque', 'clear', 'opaque', 'clear']) {
        mouse('move', target[name].x, target[name].y)
        await sleep(500)
        result.clickThrough.push({ at: name,
          rendererIgnoring: await overlay.evaluate(() => window.__companionStage.ignoring()),
          overlayReceivesClick: Number(mouse('at', target[name].x, target[name].y)) === target.hwnd })
      }
    } finally {
      mouse('move', saved[0], saved[1])
    }
  }

  if (values.fullscreen) {
    // 전체 화면 창을 잠깐 띄우면 오버레이가 내려갔다가 닫은 뒤 돌아와야 한다(감지는 5초 주기).
    // Windows는 뒤에서 뜬 창에 앞자리를 주지 않으므로, 그 자리의 창이 시험 창인 것을 확인하고 한 번 누른다.
    const mouseScript = join(root, 'scripts', 'r0', 'mouse.ps1')
    const mouse = (...args) => execFileSync('pwsh', ['-NoProfile', '-File', mouseScript, ...args.map(String)], { encoding: 'utf8' }).trim()
    const hwnd = await app.evaluate(({ BrowserWindow }) => {
      const window = new BrowserWindow({ fullscreen: true, alwaysOnTop: true, backgroundColor: '#202020' })
      globalThis.__full = window
      window.show()
      return Number(window.getNativeWindowHandle().readBigUInt64LE())
    })
    await sleep(1500)
    const saved = mouse('get').split(' ')
    try {
      mouse('move', 200, 200)
      const top = Number(mouse('at', 200, 200))
      if (top !== hwnd) {
        const bounds = await app.evaluate(() => globalThis.__full.getBounds())
        const info = execFileSync('pwsh', ['-NoProfile', '-Command',
          "Add-Type -Name I -Namespace W -MemberDefinition '[DllImport(\"user32.dll\")] public static extern int GetClassName(System.IntPtr h, System.Text.StringBuilder s, int n); [DllImport(\"user32.dll\")] public static extern int GetWindowThreadProcessId(System.IntPtr h, out int p);'; $h=[IntPtr]" + top + "; $s=[Text.StringBuilder]::new(256); $null=[W.I]::GetClassName($h,$s,256); $p=0; $null=[W.I]::GetWindowThreadProcessId($h,[ref]$p); \"$s $((Get-Process -Id $p).ProcessName)\""], { encoding: 'utf8' }).trim()
        throw new Error(`fullscreen test window is not on top: ${info} expected=${hwnd} got=${top} ${JSON.stringify(bounds)}`)
      }
      execFileSync('pwsh', ['-NoProfile', '-Command',
        "Add-Type -Name M -Namespace W -MemberDefinition '[DllImport(\"user32.dll\")] public static extern void mouse_event(uint f,int x,int y,uint d,System.UIntPtr e);'; [W.M]::mouse_event(2,0,0,0,[UIntPtr]::Zero); [W.M]::mouse_event(4,0,0,0,[UIntPtr]::Zero)"])
    } finally {
      mouse('move', saved[0], saved[1])
    }
    await sleep(7000)
    // Windows 알림 상태(2·3·4면 전체 화면). 앱의 감지는 여기에 앞 창 크기 확인을 더한다.
    result.windowsState = Number(execFileSync('pwsh', ['-NoProfile', '-Command',
      "Add-Type -Name S -Namespace W -MemberDefinition '[DllImport(\"shell32.dll\")] public static extern int SHQueryUserNotificationState(out int s);'; $s = 0; $null = [W.S]::SHQueryUserNotificationState([ref]$s); $s"], { encoding: 'utf8' }).trim())
    result.underFullscreen = await overlayInfo()
    await app.evaluate(() => globalThis.__full.destroy())
    await sleep(7000)
    result.afterFullscreen = await overlayInfo()
  }

  // 팩을 다시 고르면(여기서는 지우기: 환경 변수의 팩으로 돌아간다) 창 내용을 새로 읽고 캐릭터가 다시 선다.
  await overlay.evaluate(() => { window.__beforeReload = true })
  await main.evaluate(() => window.companion.study.request({ op: 'pack.clear' }))
  await overlay.waitForFunction(() => !window.__beforeReload && window.__companionStage, null, { timeout: 60_000 })
  result.afterPackReload = await sample()
  await sleep(800)
  await overlay.screenshot({ path: join(out, 'reloaded.png'), omitBackground: true })

  await main.evaluate(() => window.companion.overlay.toggle())
  await sleep(800)
  await overlay.screenshot({ path: join(out, 'leaving.png'), omitBackground: true }).catch(() => {})
  await sleep(1500)
  result.afterLeave = (await overlayInfo()) ?? 'closed'
  result.metrics = await app.evaluate(({ app }) => app.getAppMetrics().map((m) =>
    ({ type: m.type, workingSetMB: Math.round(m.memory.workingSetSize / 1024) })))
} finally {
  writeFileSync(join(out, 'probe.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
  await app.evaluate(({ app }) => app.quit()).catch(() => {})
  await app.close().catch(() => {})
}
