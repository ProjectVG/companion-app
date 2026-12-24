// R0 실측: 빌드한 앱을 Playwright(Electron)로 띄워 왕복·Live2D·입 파라미터·alpha를 확인한다.
//   npm run build && node scripts/r0/probe.mjs --pack <팩 폴더> --model <model3.json 상대 경로> --out <결과 폴더>
// 데이터는 --out 아래에만 쓴다. 팩은 읽기만 한다. 엔진은 echo 응답기다.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { _electron } from 'playwright-core'
import electron from 'electron'

const { values } = parseArgs({ options: { pack: { type: 'string' }, model: { type: 'string' }, out: { type: 'string' }, mouse: { type: 'boolean' } } })
const out = resolve(values.out ?? 'r0-out')
mkdirSync(out, { recursive: true })
const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const result = { console: [] }

// 첫 실행 화면을 건너뛴다.
mkdirSync(join(out, 'data'), { recursive: true })
writeFileSync(join(out, 'data', 'app-settings.json'), JSON.stringify({ onboarded: true }))
const app = await _electron.launch({
  executablePath: electron,
  args: [root, '--mute-audio'],
  cwd: root,
  env: {
    ...process.env,
    COMPANION_TEST_DISPLAY: process.env.COMPANION_TEST_DISPLAY ?? 'secondary',
    COMPANION_FEATURES: 'all', COMPANION_CHARACTER: fileURLToPath(new URL('../../../engine/tests/fixtures/characters/seoha.json', import.meta.url)),
    COMPANION_USER_DATA: join(out, 'data'),
    COMPANION_RESPONDER: 'echo',
    COMPANION_PACK_DIR: values.pack ?? '',
    COMPANION_L2D_MODEL: values.model ?? '',
    COMPANION_OPEN_WINDOWS: 'overlay',
  },
})

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function windowOf(name) {
  for (let i = 0; i < 100; i += 1) {
    const page = app.windows().find((candidate) => candidate.url().includes(`/${name}/index.html`))
    if (page) return page
    await sleep(100)
  }
  throw new Error(`no window ${name}`)
}

try {
  const main = await windowOf('app')
  const overlay = await windowOf('overlay')
  for (const [name, page] of [['app', main], ['overlay', overlay]]) {
    page.on('console', (message) => result.console.push(`${name} ${message.type()} ${message.text()}`))
    page.on('pageerror', (error) => result.console.push(`${name} pageerror ${error.message}`))
  }

  await main.locator('.app[data-connected="true"]').waitFor({ timeout: 30_000 })
  // "급해"는 사람 속도 대기를 줄인다. 첫 인사 다음의 답까지 기다린다.
  await main.getByLabel('메시지 입력').fill('급해 실측 시험')
  await main.getByRole('button', { name: '보내기' }).click()
  await main.locator('.line.seoha .bubble:not(.typing)').nth(1).waitFor({ timeout: 60_000 })
  result.roundTrip = 'ok'
  result.bridge = {
    app: await main.evaluate(() => Object.keys(window.companion).sort().join(',')),
    overlay: await overlay.evaluate(() => Object.keys(window.companion).sort().join(',')),
    nodeInRenderer: await main.evaluate(() => typeof window.require + ',' + typeof window.process),
  }
  await main.screenshot({ path: join(out, 'app.png') })

  if (values.model) {
    // 콘솔 수집 전에 난 로드 오류를 보려고 다시 읽는다.
    await overlay.reload()
    await overlay.waitForFunction(() => window.__companionStage || document.querySelector('p'), null, { timeout: 60_000 })
    result.model = await overlay.evaluate(() => {
      const stage = window.__companionStage
      if (!stage) return { loaded: false, notice: document.querySelector('p')?.textContent }
      const gl = stage.app.renderer.gl
      return {
        loaded: true,
        loadMs: Math.round(stage.loadMs),
        ...stage.info(),
        webgl: gl.getParameter(gl.VERSION),
        size: [innerWidth, innerHeight, devicePixelRatio],
      }
    })
    if (result.model.loaded) {
      await sleep(2000)
      result.fps = await overlay.evaluate(() => Math.round(window.__companionStage.fps()))
      // 입 파라미터: 0과 1에서 화면을 찍어 달라진 픽셀 수를 센다. 물리·호흡 흔들림과 비교하려고 0끼리도 찍는다.
      const shot = async (value, name) => {
        await overlay.evaluate((v) => window.__companionStage.setMouth(v), value)
        await sleep(400)
        result.applied = [...(result.applied ?? []), await overlay.evaluate(() => window.__companionStage.info().mouth)]
        return (await overlay.screenshot({ path: join(out, name), omitBackground: true })).toString('base64')
      }
      const shots = [await shot(0, 'mouth0.png'), await shot(0, 'mouth0b.png'), await shot(1, 'mouth1.png')]
      result.mouth = await overlay.evaluate(async ([a, b, c]) => {
        const pixels = async (data) => {
          const bitmap = await createImageBitmap(await (await fetch('data:image/png;base64,' + data)).blob())
          const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
          const context = canvas.getContext('2d')
          context.drawImage(bitmap, 0, 0)
          return context.getImageData(0, 0, bitmap.width, bitmap.height)
        }
        const [x, y, z] = [await pixels(a), await pixels(b), await pixels(c)]
        const diff = (p, q) => {
          let count = 0
          let box = [Infinity, Infinity, -1, -1]
          for (let i = 0; i < p.data.length; i += 4) {
            let delta = 0
            for (let k = 0; k < 4; k += 1) delta = Math.max(delta, Math.abs(p.data[i + k] - q.data[i + k]))
            if (delta > 24) {
              count += 1
              const px = (i / 4) % p.width
              const py = Math.floor(i / 4 / p.width)
              box = [Math.min(box[0], px), Math.min(box[1], py), Math.max(box[2], px), Math.max(box[3], py)]
            }
          }
          return { count, box }
        }
        return { idle: diff(x, y), open: diff(x, z) }
      }, shots)
      await overlay.evaluate(() => window.__companionStage.setMouth(null))

      // alpha: 격자로 읽어 불투명 비율과, 시험에 쓸 불투명·투명 좌표 하나씩을 구한다.
      result.alpha = await overlay.evaluate(async () => {
        const stage = window.__companionStage
        const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
        const read = async (x, y) => { stage.alphaAt(x, y); await frame(); return stage.alphaAt(x, y) }
        let opaque = null
        let clear = null
        let hits = 0
        let total = 0
        for (let y = 20; y < innerHeight; y += 40) {
          for (let x = 20; x < innerWidth; x += 40) {
            const alpha = await read(x, y)
            total += 1
            if (alpha >= 250) { hits += 1; if (!opaque || Math.hypot(x - innerWidth / 2, y - innerHeight / 2) < Math.hypot(opaque[0] - innerWidth / 2, opaque[1] - innerHeight / 2)) opaque = [x, y] }
            if (alpha === 0 && !clear) clear = [x, y]
          }
        }
        return { opaque, clear, opaqueRatio: Math.round((hits / total) * 100) / 100 }
      })
    }
  }

  // 클릭 통과: --mouse를 줄 때만 커서를 잠깐 옮긴다(클릭하지 않고, 끝나면 되돌린다).
  if (values.mouse && result.alpha?.opaque && result.alpha.clear) {
    const script = join(root, 'scripts', 'r0', 'mouse.ps1')
    const mouse = (...args) => execFileSync('pwsh', ['-NoProfile', '-File', script, ...args.map(String)], { encoding: 'utf8' }).trim()
    const target = await app.evaluate(({ BrowserWindow, screen }, points) => {
      const window = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('/overlay/'))
      const bounds = window.getContentBounds()
      const toScreen = ([x, y]) => screen.dipToScreenPoint({ x: bounds.x + x, y: bounds.y + y })
      return { hwnd: Number(window.getNativeWindowHandle().readBigUInt64LE()), opaque: toScreen(points.opaque), clear: toScreen(points.clear) }
    }, result.alpha)
    const saved = mouse('get').split(' ')
    result.clickThrough = []
    try {
      for (const [name, point] of [['opaque', target.opaque], ['clear', target.clear], ['opaque', target.opaque], ['clear', target.clear]]) {
        const before = Date.now()
        mouse('move', point.x, point.y)
        await sleep(400)
        result.clickThrough.push({
          at: name,
          rendererIgnoring: await overlay.evaluate(() => window.__companionStage.ignoring()),
          overlayReceivesClick: Number(mouse('at', point.x, point.y)) === target.hwnd,
          ms: Date.now() - before,
        })
      }
    } finally {
      mouse('move', saved[0], saved[1])
    }
  }

  result.metrics = await app.evaluate(({ app }) => app.getAppMetrics().map((m) =>
    ({ type: m.type, pid: m.pid, workingSetMB: Math.round(m.memory.workingSetSize / 1024) })))
} finally {
  writeFileSync(join(out, 'probe.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
  await app.evaluate(({ app }) => app.quit()).catch(() => {})
  await app.close().catch(() => {})
}
