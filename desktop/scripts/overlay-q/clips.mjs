// 클립용 합성 프레임: 시선 따라가기·표정·등장과 퇴장. 화면을 녹화하지 않는다(harness.mjs 머리말).
// 오버레이 페이지를 투명 PNG로 캡처하고 창 위치·가짜 커서를 함께 남기면 compose.py가 단색 배경 위에 합친다.
//   node scripts/overlay-q/clips.mjs --pack <팩 폴더> --out <폴더> [--only gaze,expressions,enter-exit]
//   python scripts/overlay-q/compose.py <폴더>/gaze   → <폴더>/gaze.mp4
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { launch, quietArea, sleep } from './harness.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, only: { type: 'string' } } })
const out = resolve(values.out ?? 'q-out')
const only = values.only?.split(',')
const WORK = quietArea()
const AREA = { x: WORK.x, y: WORK.y + WORK.height - 740, width: Math.min(1080, WORK.width), height: 740 }
const h = await launch({ pack: values.pack, out, settings: { overlayPosition: { x: AREA.x + 330, y: AREA.y + 119 }, overlayScale: 1 } })

const overlayPage = () => h.app.windows().find((page) => !page.isClosed() && page.url().includes('/overlay/index.html'))
let cursorNow = null
let labelNow = ''

/** 프레임을 계속 캡처하는 표본 추출기. stop()하면 frames.json을 쓴다. */
function sampler(name) {
  const dir = join(out, name)
  mkdirSync(dir, { recursive: true })
  const samples = []
  let running = true
  const loop = (async () => {
    for (let i = 0; running; i += 1) {
      const page = overlayPage()
      let bounds = null
      let png = null
      try {
        if (page) [bounds, png] = await Promise.all([h.info().then((info) => info?.bounds ?? null), page.screenshot({ omitBackground: true })])
      } catch { bounds = null }
      if (bounds && png) writeFileSync(join(dir, `o${i}.png`), png)
      samples.push({ i, at: Date.now(), overlay: bounds && png ? bounds : null, victim: null, cursor: cursorNow, label: labelNow })
      await sleep(25)
    }
  })()
  return async () => {
    running = false
    await loop
    writeFileSync(join(dir, 'frames.json'), JSON.stringify({ area: AREA, work: WORK, samples }))
    console.log(name, samples.length, 'samples')
  }
}

const probe = (fn, ...args) => overlayPage().evaluate(fn, ...args)
const hold = (mood) => probe((mood) => window.__overlayProbe.override({ mood, hour: 14, activity: 'day_off' }), mood)

try {
  await sleep(2500)
  if (!only || only.includes('gaze')) {
    await hold('neutral')
    cursorNow = { x: AREA.x + 40, y: AREA.y + 40 }
    await h.cursor(cursorNow.x, cursorNow.y)
    await sleep(1000)
    const b = (await h.info()).bounds
    const head = { x: b.x + b.width / 2, y: b.y + 190 }
    const stop = sampler('gaze')
    const t0 = Date.now()
    // 0~1.4 오른쪽, ~2.8 왼쪽, ~4.2 위, ~5.6 아래, 이후 4초 동안 머리 둘레를 한 바퀴.
    const path = (t) => {
      if (t < 1.4) return [380, 0]
      if (t < 2.8) return [-380, 0]
      if (t < 4.2) return [0, -330]
      if (t < 5.6) return [0, 280]
      const a = ((t - 5.6) / 4) * Math.PI * 2
      return [Math.cos(a) * 340, Math.sin(a) * 260]
    }
    while ((Date.now() - t0) / 1000 < 9.6) {
      const [dx, dy] = path((Date.now() - t0) / 1000)
      cursorNow = { x: head.x + dx, y: head.y + dy }
      await h.cursor(cursorNow.x, cursorNow.y)
      await sleep(40)
    }
    await stop()
    cursorNow = null
  }

  if (!only || only.includes('expressions')) {
    await h.cursor(AREA.x + 40, AREA.y + 40)
    const stop = sampler('expressions')
    for (const [label, mood, seconds] of [['평소', 'neutral', 1.6], ['기쁨', 'joy', 3.2], ['미안함', 'dismay', 3.2], ['졸림', 'sleepy', 3.4]]) {
      labelNow = label
      await hold(mood)
      await sleep(seconds * 1000)
    }
    labelNow = '놀람'
    await hold('neutral')
    await sleep(800)
    await probe(() => window.__overlayProbe.react('startle'))
    await sleep(1800)
    labelNow = ''
    await stop()
  }

  if (!only || only.includes('enter-exit')) {
    const stop = sampler('enter-exit')
    labelNow = '서 있기'
    await sleep(1200)
    labelNow = '퇴장: 손을 흔들고 내려간다'
    await probe(() => window.companion.overlay.toggle())
    await sleep(3200)
    labelNow = '등장: 아래에서 올라온다'
    await h.main.evaluate(() => window.companion.overlay.toggle())
    await sleep(5000)
    labelNow = ''
    await stop()
  }
} finally {
  await h.close()
}
