// 같이 있기 확인용 공통 실행기: 빌드한 앱을 개인 시험 팩으로 띄우고 오버레이 창을 돌려준다.
// 가짜 TTS·echo 응답기라 모델 호출이 없다. 데이터 폴더는 --out 아래에만 쓴다.
//
// 시험 규칙(소유자가 같은 PC를 쓴다): 실제 마우스·OS 드래그·포커스를 쓰지 않는다.
//  - 커서는 COMPANION_FAKE_CURSOR=1로 메인에 좌표를 넣는다(h.cursor). 끌기는 IPC(overlay.drag)와 가짜 커서로 흉내 낸다.
//  - 창은 COMPANION_TEST_DISPLAY=secondary로 주 화면이 아닌 모니터에 포커스 없이 띄운다(보조 모니터가 없으면 주 화면).
//  - 소리는 모두 끈다: --mute-audio 인자와 (COMPANION_TEST_DISPLAY일 때) 메인의 webContents.setAudioMuted(true).
//  - 녹화·캡처도 그 모니터 영역만 잡는다(h.area).
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import electron from 'electron'

export const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** 모니터 목록(주 화면 여부, 배율, 영역). */
let cachedDisplays
export function displays() {
  if (cachedDisplays) return cachedDisplays
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE'))
  const text = execFileSync(electron, [join(root, 'scripts', 'overlay-q', 'displays.cjs')], { encoding: 'utf8', env })
  cachedDisplays = JSON.parse(text.split('\n').find((line) => line.startsWith('DISPLAYS '))?.slice(9) ?? '[]')
  return cachedDisplays
}

/** 시험 창을 둘 작업 영역: 주 화면이 아닌 모니터. 없으면 주 화면을 건드리지 않도록 실패한다. */
export function quietArea(display = 'secondary') {
  // hidden: 창을 화면에 띄우지 않으므로(메인이 show를 막는다) 주 화면 작업 영역의 좌표만 빌려 쓴다(CI에는 보조 모니터가 없다).
  if (display === 'hidden') return (displays().find((item) => item.primary) ?? displays()[0]).workArea
  const second = displays().find((item) => !item.primary)
  if (!second) throw new Error('보조 모니터가 없다: 주 화면에는 시험 창을 띄우지 않는다')
  return second.workArea
}

/** 실행 직후 검사: 모든 창이 보조 모니터 작업 영역 안(x가 그 왼쪽 끝 이상)에 있는지. 어긋난 창 목록을 돌려준다. */
export async function stray(app, display = 'secondary') {
  if (display === 'hidden') return []
  const area = quietArea(display)
  return app.evaluate(({ BrowserWindow }, area) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
    .map((w) => ({ title: w.getTitle(), ...w.getBounds() })).filter((b) => b.x < area.x || b.x >= area.x + area.width), area)
}

export async function launch({ pack, out, scale, extraEnv = {}, settings = {}, display = 'secondary', noModel = false }) {
  const area = quietArea(display)
  const fallback = { x: area.x + area.width - 450, y: area.y + area.height - 700 }
  const data = join(out, 'data')
  rmSync(data, { recursive: true, force: true })
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'app-settings.json'), JSON.stringify({ onboarded: true, overlayPosition: fallback, ...settings }))
  const app = await _electron.launch({
    executablePath: electron,
    args: [root, '--mute-audio', ...(scale ? [`--force-device-scale-factor=${scale}`] : [])],
    cwd: root,
    env: { ...process.env, COMPANION_FEATURES: 'all', COMPANION_CHARACTER: fileURLToPath(new URL('../../../engine/tests/fixtures/characters/seoha.json', import.meta.url)), COMPANION_USER_DATA: data, COMPANION_RESPONDER: 'echo', COMPANION_VOICE_ENGINE: 'fake',
      COMPANION_PACK_DIR: resolve(pack), COMPANION_OPEN_WINDOWS: 'overlay', COMPANION_FAKE_CURSOR: '1', COMPANION_TEST_DISPLAY: display, ...extraEnv },
  })
  /** 메인 프로세스의 커서 공급원에 좌표를 넣는다(화면 좌표). 실제 커서는 움직이지 않는다. */
  const cursor = (x, y) => app.evaluate((_, point) => { globalThis.__fakeCursor = point }, { x: Math.round(x), y: Math.round(y) })
  await cursor(area.x + area.width / 2, area.y + area.height / 2)
  const windowOf = async (name) => {
    for (let i = 0; i < 300; i += 1) {
      const page = app.windows().find((candidate) => candidate.url().includes(`/${name}/index.html`))
      if (page) return page
      await sleep(100)
    }
    throw new Error(`no window ${name}`)
  }
  const main = await windowOf('app')
  const overlay = await windowOf('overlay')
  const logs = []
  for (const [name, page] of [['app', main], ['overlay', overlay]]) {
    page.on('console', (message) => logs.push(`${name} ${message.type()} ${message.text()}`))
    page.on('pageerror', (error) => logs.push(`${name} pageerror ${error.message}`))
  }
  // 모델이 없으면 무대(Live2D)가 뜨지 않는다. 오버레이 페이지의 시험 손잡이만 기다린다.
  await overlay.waitForFunction(noModel ? () => window.__overlayProbe : () => window.__companionStage, null, { timeout: 90_000 })
  await main.locator('.app[data-connected="true"]').waitFor({ timeout: 45_000 })
  // 기본 앱을 숨겨야 오버레이에 말풍선이 뜬다.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .find((w) => w.webContents.getURL().includes('/app/'))?.hide())
  const info = () => app.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes('/overlay/'))
    return window && { bounds: window.getBounds(), visible: window.isVisible(), workArea: screen.getDisplayMatching(window.getBounds()).workArea }
  })
  const close = async () => {
    await app.evaluate(({ app }) => app.quit()).catch(() => {})
    await app.close().catch(() => {})
  }
  /** 오버레이 창을 IPC로 끈다(가짜 커서를 단계별로 옮긴다). 실제 마우스는 쓰지 않는다. */
  const drag = async (from, to, steps = 24) => {
    await cursor(from.x, from.y)
    await overlay.evaluate(() => window.companion.overlay.drag('start'))
    for (let i = 1; i <= steps; i += 1) {
      await cursor(from.x + (to.x - from.x) * (i / steps), from.y + (to.y - from.y) * (i / steps))
      await overlay.evaluate(() => window.companion.overlay.drag('move'))
      await sleep(16)
    }
    await overlay.evaluate(() => window.companion.overlay.drag('end'))
  }
  return { app, main, overlay, logs, info, close, windowOf, area, cursor, drag }
}
