// 창 위에 앉기(O3) 확인: 시험 창(다른 프로세스)을 띄우고 캐릭터를 끌어다 놓으면 앉고, 창을 끌면 따라 움직이고,
// 창을 닫으면 작업 표시줄 쪽으로 내려앉는다. --record면 합성용 프레임(perch/)을 남긴다. python compose.py <out>/perch로 영상(<out>/perch.mp4)을 만든다.
//   npm run build && node scripts/overlay-q/perch.mjs --pack <팩 폴더> --out <폴더> [--record]
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import electron from 'electron'
import { launch, quietArea, root, sleep } from './harness.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, record: { type: 'boolean' } } })
const out = resolve(values.out ?? 'q-out')
mkdirSync(out, { recursive: true })

// 배경 창이 덮는 영역(물리 픽셀 = DIP, 배율 100% 가정): 주 화면이 아닌 모니터의 아래쪽. 이 안만 녹화한다.
// 실제 마우스·주 화면·포커스는 쓰지 않는다(harness.mjs 머리말).
const WORK = quietArea()
// 아래쪽 740px만 쓴다: 소유자의 창이 위쪽에 열려 있을 수 있어 녹화에 찍히지 않게 피한다(녹화 뒤에는 프레임을 보고 확인한다).
const AREA = { x: WORK.x, y: WORK.y + WORK.height - 740, width: Math.min(1080, WORK.width), height: 740 }
const cmdFile = join(out, 'stage-cmd.jsonl')
writeFileSync(cmdFile, '')
const stage = spawn(electron, [join(root, 'scripts', 'overlay-q', 'stage-main.cjs'), `--area=${JSON.stringify(AREA)}`, `--win=${JSON.stringify({ x: AREA.x + 300, y: AREA.y + 380, width: 560, height: 340 })}`, `--cmd=${cmdFile}`], {
  stdio: ['ignore', 'pipe', 'inherit'], env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'ELECTRON_RUN_AS_NODE')) })
const events = []
const waiters = []
createInterface({ input: stage.stdout }).on('line', (line) => {
  let message
  try { message = JSON.parse(line) } catch { return }
  events.push(message)
  for (const waiter of waiters.splice(0)) waiter(message)
})
const next = (key) => new Promise((resolve) => {
  const hit = events.find((event) => key in event)
  if (hit) { events.splice(events.indexOf(hit), 1); return resolve(hit[key]) }
  const wait = (message) => (key in message ? (events.splice(events.indexOf(message), 1), resolve(message[key])) : waiters.push(wait))
  waiters.push(wait)
})
const command = (message) => appendFileSync(cmdFile, `${JSON.stringify(message)}\n`)

const result = { steps: [] }
try {
  const ready = await next('ready')
  result.stage = ready
  const h = await launch({ pack: values.pack, out, settings: { overlayPosition: { x: AREA.x + 700, y: AREA.y + 20 }, overlayScale: 0.6 } })
  try {
    await sleep(1500)
    const info = async () => (await h.info()).bounds
    const dragTo = async (cursor, from) => {
      const b = await info()
      const grab = from ?? { x: b.x + b.width / 2, y: b.y + b.height * 0.6 }
      await h.drag(grab, cursor)
      return grab
    }
    // 화면 녹화 대신 합성 프레임: 보조 모니터에 소유자의 창이 열려 있을 수 있어 화면을 찍지 않는다.
    // 오버레이 페이지를 투명 PNG로 캡처하고(소유자 화면이 섞이지 않는다) 오버레이·시험 창의 위치를 함께 남기면
    // compose.py가 단색 배경 위에 합쳐 영상으로 만든다.
    const track = { win: { ...ready.win }, glide: null, open: true }
    const victimAt = (now) => {
      if (!track.open) return null
      const g = track.glide
      if (!g) return { ...track.win }
      const u = Math.min(1, (now - g.start) / g.ms)
      const e = u * u * (3 - 2 * u)
      return { ...track.win, x: Math.round(g.from.x + (g.to.x - g.from.x) * e), y: Math.round(g.from.y + (g.to.y - g.from.y) * e) }
    }
    const samples = []
    let sampling = false
    let sampler = Promise.resolve()
    const record = () => {
      if (!values.record) return
      mkdirSync(join(out, 'perch'), { recursive: true })
      sampling = true
      sampler = (async () => {
        for (let i = 0; sampling; i += 1) {
          const [bounds, png] = await Promise.all([info(), h.overlay.screenshot({ omitBackground: true })])
          const at = Date.now()
          writeFileSync(join(out, 'perch', `o${i}.png`), png)
          samples.push({ i, at, overlay: bounds, victim: victimAt(at) })
          await sleep(30)
        }
      })()
    }
    record()
    await sleep(500)
    // 1) 시험 창 위 가장자리로 끌어다 놓는다. 발이 40px 안이면 앉는다.
    const win = ready.win
    const before = await info()
    const grabAt = { x: before.x + before.width / 2, y: before.y + before.height * 0.6 }
    const wantX = win.x + win.width * 0.55 - before.width / 2
    const pad = Math.round(before.height * 0.03) // 발 아래 그림자 여백
    const wantY = win.y - before.height + pad - 14 // 가장자리 위 14px: 붙는 범위 안
    await dragTo({ x: Math.round(wantX + (grabAt.x - before.x)), y: Math.round(wantY + (grabAt.y - before.y)) }, grabAt)
    await sleep(600)
    const perched = await info()
    result.steps.push({ step: 'dropped_near_edge', window: win, overlay: perched,
      feetMinusTop: perched.y + perched.height - pad - win.y,
      state: await h.overlay.evaluate(async () => (await window.companion.state.snapshot()).data.state.overlay.perch) })
    // 2) 시험 창을 끈다: 따라오는지(발과 가장자리 간격)를 재 본다.
    const gaps = []
    command({ glide: { x: win.x - 260, y: win.y + 20, ms: 1400 } })
    track.glide = { from: { x: win.x, y: win.y }, to: { x: win.x - 260, y: win.y + 20 }, ms: 1400, start: Date.now() }
    const t0 = Date.now()
    while (Date.now() - t0 < 1500) {
      const o = await info()
      gaps.push({ t: Date.now() - t0, x: o.x, feet: o.y + o.height })
      await sleep(40)
    }
    const moved = await next('glided')
    await sleep(400)
    const after = await info()
    result.steps.push({ step: 'followed_drag', victim: moved, overlay: after, feetMinusTop: after.y + after.height - pad - moved.y,
      dxMatches: Math.abs((after.x - perched.x) - (moved.x - win.x)) <= 3, samples: gaps.filter((_, i) => i % 5 === 0) })
    await sleep(800)
    // 3) 창을 닫는다: 내려앉는다.
    command({ close: 1 })
    await next('closed')
    track.open = false
    const falling = []
    for (let i = 0; i < 16; i += 1) {
      falling.push((await info()).y)
      await sleep(60)
    }
    await sleep(500)
    const landed = await info()
    const area = (await h.info()).workArea
    result.steps.push({ step: 'closed_and_fell', y: falling, landedFeet: landed.y + landed.height - pad, ground: area.y + area.height,
      state: await h.overlay.evaluate(async () => (await window.companion.state.snapshot()).data.state.overlay.perch) })
    sampling = false
    await sampler
    if (samples.length) writeFileSync(join(out, 'perch', 'frames.json'), JSON.stringify({ area: AREA, work: WORK, samples }))
  } finally {
    result.logs = h.logs.filter((line) => !/ log |\[CSM\]/.test(line))
    await h.close()
  }
} finally {
  command({ quit: 1 })
  writeFileSync(join(out, 'perch.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
  setTimeout(() => stage.kill(), 1500)
}
