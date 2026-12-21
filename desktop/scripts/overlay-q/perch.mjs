// 창 위에 앉기(O3) 확인: 시험 창(다른 프로세스)을 띄우고 캐릭터를 끌어다 놓으면 앉고, 창을 끌면 따라 움직이고,
// 창을 닫으면 작업 표시줄 쪽으로 내려앉는다. --record면 단색 배경 위에서 화면을 10초 녹화한다.
//   npm run build && node scripts/overlay-q/perch.mjs --pack <팩 폴더> --out <폴더> [--record]
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import electron from 'electron'
import { launch, root, sleep } from './harness.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, record: { type: 'boolean' } } })
const out = resolve(values.out ?? 'q-out')
mkdirSync(out, { recursive: true })
const mouseScript = join(root, 'scripts', 'r0', 'mouse.ps1')
const mouse = (...args) => execFileSync('pwsh', ['-NoProfile', '-File', mouseScript, ...args.map(String)], { encoding: 'utf8' }).trim()
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg'

// 배경 창이 덮는 영역(물리 픽셀 = DIP, 배율 100% 가정). 이 안만 녹화한다.
const AREA = { x: 60, y: 0, width: 1400, height: 1032 }
const cmdFile = join(out, 'stage-cmd.jsonl')
writeFileSync(cmdFile, '')
const stage = spawn(electron, [join(root, 'scripts', 'overlay-q', 'stage-main.cjs'), `--area=${JSON.stringify(AREA)}`, `--win=${JSON.stringify({ x: 520, y: 620, width: 560, height: 340 })}`, `--cmd=${cmdFile}`], {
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
let recorder
try {
  const ready = await next('ready')
  result.stage = ready
  const h = await launch({ pack: values.pack, out, settings: { overlayPosition: { x: 1000, y: 60 }, overlayScale: 0.8 } })
  try {
    await sleep(1500)
    const info = async () => (await h.info()).bounds
    const dragTo = async (cursor, from) => {
      const b = await info()
      const grab = from ?? { x: b.x + b.width / 2, y: b.y + b.height * 0.6 }
      mouse('move', grab.x, grab.y)
      await sleep(80)
      await h.overlay.evaluate(() => window.companion.overlay.drag('start'))
      const steps = 24
      for (let i = 1; i <= steps; i += 1) {
        const u = i / steps
        mouse('move', Math.round(grab.x + (cursor.x - grab.x) * u), Math.round(grab.y + (cursor.y - grab.y) * u))
        await h.overlay.evaluate(() => window.companion.overlay.drag('move'))
        await sleep(16)
      }
      await h.overlay.evaluate(() => window.companion.overlay.drag('end'))
      return grab
    }
    const record = (name, seconds) => {
      if (!values.record) return
      recorder = spawn(FFMPEG, ['-y', '-f', 'gdigrab', '-framerate', '30', '-offset_x', String(AREA.x), '-offset_y', String(AREA.y),
        '-video_size', `${AREA.width}x${AREA.height}`, '-i', 'desktop', '-t', String(seconds), '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-crf', '20', join(out, `${name}.mp4`)], { stdio: 'ignore' })
    }
    const saved = mouse('get').split(' ')

    record('perch', 13)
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
    command({ glide: { x: win.x - 260, y: win.y + 90, ms: 1400 } })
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
    mouse('move', saved[0], saved[1])
    if (recorder) await new Promise((done) => recorder.on('exit', done))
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
