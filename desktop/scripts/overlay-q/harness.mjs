// 같이 있기 확인용 공통 실행기: 빌드한 앱을 개인 시험 팩으로 띄우고 오버레이 창을 돌려준다.
// 가짜 TTS·echo 응답기라 모델 호출이 없다. 데이터 폴더는 --out 아래에만 쓴다.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron } from 'playwright-core'
import electron from 'electron'

export const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

export async function launch({ pack, out, scale, extraEnv = {}, settings = {} }) {
  const data = join(out, 'data')
  rmSync(data, { recursive: true, force: true })
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'app-settings.json'), JSON.stringify({ onboarded: true, ...settings }))
  const app = await _electron.launch({
    executablePath: electron,
    args: [root, ...(scale ? [`--force-device-scale-factor=${scale}`] : [])],
    cwd: root,
    env: { ...process.env, COMPANION_USER_DATA: data, COMPANION_RESPONDER: 'echo', COMPANION_VOICE_ENGINE: 'fake',
      COMPANION_PACK_DIR: resolve(pack), COMPANION_OPEN_WINDOWS: 'overlay', ...extraEnv },
  })
  app.process().stdout?.on('data', (chunk) => { if (process.env.COMPANION_DEBUG_PERCH) process.stdout.write(String(chunk)) })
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
  await overlay.waitForFunction(() => window.__companionStage, null, { timeout: 90_000 })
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
  return { app, main, overlay, logs, info, close, windowOf }
}
