// O9 실측: 오버레이가 쓰는 CPU와 프레임 수를 상황별로 잰다(오버레이 렌더러 + GPU + 메인 프로세스).
// 실제 마우스는 쓰지 않는다(가짜 커서). 숨은 앱 창과 엔진(Python)은 오버레이 몫이 아니라 빼고 따로 적는다.
//   node scripts/overlay-q/cpu.mjs --pack <팩 폴더> --out <폴더> [--seconds 25]
import { cpus } from 'node:os'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { launch, quietArea, sleep } from './harness.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, seconds: { type: 'string' } } })
const out = resolve(values.out ?? 'q-out')
mkdirSync(out, { recursive: true })
const seconds = Number(values.seconds ?? 25)
const cores = cpus().length
const WORK = quietArea()
const h = await launch({ pack: values.pack, out, settings: { overlayPosition: { x: WORK.x + 330, y: WORK.y + WORK.height - 640 + 19 }, overlayScale: 1 } })

const pids = await h.app.evaluate(({ BrowserWindow }) => {
  const find = (part) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes(part))?.webContents.getOSProcessId()
  return { overlay: find('/overlay/'), app: find('/app/') }
})
const metrics = () => h.app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, cpu: m.cpu.percentCPUUsage, mem: m.memory.workingSetSize })))
// 실제로 그려진 프레임 수: 티커가 throttle된 뒤 불리는 콜백을 센다(ticker.FPS는 순간값이라 흔들린다).
await h.overlay.evaluate(() => { window.__ticks = 0; window.__companionStage.app.ticker.add(() => { window.__ticks += 1 }) })
let lastTicks = 0
let lastAt = Date.now()
const fps = async () => {
  const ticks = await h.overlay.evaluate(() => window.__ticks)
  const now = Date.now()
  const rate = ((ticks - lastTicks) * 1000) / (now - lastAt)
  lastTicks = ticks
  lastAt = now
  return rate
}

/** 상황 하나를 seconds초 동안 재서 프로세스별 평균을 낸다. drive(t)는 매 100ms 부른다. */
async function measure(name, drive) {
  await metrics()
  const started = Date.now()
  const rows = []
  const fpsList = []
  let next = started + 1000
  while (Date.now() - started < seconds * 1000) {
    await drive?.((Date.now() - started) / 1000)
    await sleep(100)
    if (Date.now() >= next) {
      next += 1000
      rows.push(await metrics())
      fpsList.push(await fps())
    }
  }
  const avg = (pick) => rows.reduce((sum, row) => sum + row.filter(pick).reduce((inner, m) => inner + m.cpu, 0), 0) / rows.length
  const overlay = avg((m) => m.pid === pids.overlay)
  const gpu = avg((m) => m.type === 'GPU')
  const browser = avg((m) => m.type === 'Browser')
  const hiddenApp = avg((m) => m.pid === pids.app)
  const total = overlay + gpu + browser
  const fpsNums = fpsList.filter((value) => typeof value === 'number')
  const result = { name, seconds, fps: +(fpsNums.reduce((s, v) => s + v, 0) / Math.max(1, fpsNums.length)).toFixed(1),
    overlayRendererPct: +overlay.toFixed(2), gpuPct: +gpu.toFixed(2), mainPct: +browser.toFixed(2),
    totalOfOneCorePct: +total.toFixed(2), totalOfWholePcPct: +(total / cores).toFixed(2), hiddenAppWindowPct: +hiddenApp.toFixed(2) }
  console.log(JSON.stringify(result))
  return result
}

const results = { cores, display: WORK, scenarios: [] }
try {
  await sleep(4000)
  const hold = (mood) => h.overlay.evaluate((mood) => window.__overlayProbe.override({ mood, hour: 14, activity: 'day_off' }), mood)
  await hold('neutral')
  const b = (await h.info()).bounds
  const head = { x: b.x + b.width / 2, y: b.y + 190 }

  // 1) 가만히 있기(커서도 멈춤): 30fps로 내려가야 한다.
  await h.cursor(WORK.x + 40, WORK.y + 40)
  await sleep(8000)
  results.scenarios.push(await measure('still', null))

  // 2) 움직이기: 커서가 머리 둘레를 계속 돈다 → 시선·머리가 계속 움직여 60fps.
  results.scenarios.push(await measure('active-gaze', async (t) => {
    await h.cursor(head.x + Math.cos(t * 1.6) * 320, head.y + Math.sin(t * 1.6) * 240)
  }))

  // 3) 말하기: 목소리 흐름과 말풍선이 있는 동안(가짜 입 열기).
  await h.cursor(WORK.x + 40, WORK.y + 40)
  results.scenarios.push(await measure('speaking', async (t) => {
    await h.overlay.evaluate((t) => window.__companionStage?.setMouth?.(Math.abs(Math.sin(t * 9)) * 0.7), t)
  }))
  await h.overlay.evaluate(() => window.__companionStage?.setMouth?.(null))

  // 4) 구석에 숨기기: 12fps.
  const grab = { x: b.x + b.width / 2, y: b.y + b.height * 0.6 }
  await h.cursor(WORK.x + 40, WORK.y + 40)
  await h.drag(grab, { x: WORK.x + WORK.width - 1, y: grab.y })
  await h.cursor(WORK.x + WORK.width / 2, WORK.y + 300) // 커서가 멀어져야 숨은 채로 있다
  await sleep(4000)
  results.dockState = await h.overlay.evaluate(async () => { const { dock, peek } = (await window.companion.state.snapshot()).data.state.overlay; return { dock, peek } })
  console.log('dock', JSON.stringify(results.dockState))
  results.scenarios.push(await measure('docked-hidden', null))
} finally {
  writeFileSync(join(out, 'cpu.json'), JSON.stringify(results, null, 2))
  await h.close()
}
