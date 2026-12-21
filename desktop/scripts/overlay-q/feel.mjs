// 시선 따라가기(O1)와 구석에서 얼굴 내밀기(O4) 확인. 실제 커서를 옮긴다(클릭하지 않고, 끝나면 되돌린다).
//   npm run build && node scripts/overlay-q/feel.mjs --pack <팩 폴더> --out <폴더>
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { launch, root, sleep } from './harness.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' } } })
const out = resolve(values.out ?? 'q-out')
mkdirSync(out, { recursive: true })
const mouseScript = join(root, 'scripts', 'r0', 'mouse.ps1')
const mouse = (...args) => execFileSync('pwsh', ['-NoProfile', '-File', mouseScript, ...args.map(String)], { encoding: 'utf8' }).trim()
const result = {}
const h = await launch({ pack: values.pack, out, settings: { overlayPosition: { x: 1400, y: 300 }, overlayScale: 0.9 } })
const saved = mouse('get').split(' ')
try {
  await sleep(2000)
  const bounds = async () => (await h.info()).bounds
  const params = () => h.overlay.evaluate(() => window.__overlayProbe.params())
  const hold = (mood) => h.overlay.evaluate((mood) => window.__overlayProbe.override({ mood, hour: 14, activity: 'day_off' }), mood)
  await hold('neutral')

  // 1) 시선: 커서를 머리 둘레 네 곳으로 옮기고 0.9초 뒤 시선·머리 값과 캡처를 남긴다.
  const b = await bounds()
  const head = { x: b.x + b.width / 2, y: b.y + b.height * 0.42 }
  const spots = { right: [head.x + 260, head.y], left: [head.x - 260, head.y], up: [head.x, head.y - 200], down: [head.x, head.y + 200] }
  result.gaze = {}
  for (const [name, [x, y]] of Object.entries(spots)) {
    mouse('move', Math.round(x), Math.round(y))
    await sleep(900)
    const p = await params()
    result.gaze[name] = { gaze_x: +p.gaze_x.toFixed(2), gaze_y: +p.gaze_y.toFixed(2), head_x: +p.head_x.toFixed(1), head_y: +p.head_y.toFixed(1) }
    await h.overlay.screenshot({ path: join(out, `gaze-${name}.png`), omitBackground: true })
  }
  // 부드러움: 오른쪽 → 왼쪽으로 커서가 튀었을 때 시선이 따라가는 곡선(0.1초 간격).
  mouse('move', Math.round(spots.right[0]), Math.round(spots.right[1]))
  await sleep(1200)
  mouse('move', Math.round(spots.left[0]), Math.round(spots.left[1]))
  const curve = []
  for (let i = 0; i < 14; i += 1) {
    const p = await params()
    curve.push([+p.gaze_x.toFixed(2), +p.head_x.toFixed(1)])
    await sleep(100)
  }
  result.gazeCurve = { note: '[gaze_x, head_x] 100ms 간격. 커서는 오른쪽(+)에서 왼쪽(-)으로 한 번에 옮김', curve }
  mouse('move', saved[0], saved[1])

  // 2) 구석: 오른쪽 가장자리 밖으로 끌어 넣어 숨긴다 → 커서가 다가오면 내밀고, 멀어지면 다시 숨는다.
  const drag = async (to) => {
    const bb = await bounds()
    const grab = { x: bb.x + bb.width / 2, y: bb.y + bb.height * 0.6 }
    mouse('move', grab.x, grab.y)
    await sleep(80)
    await h.overlay.evaluate(() => window.companion.overlay.drag('start'))
    for (let i = 1; i <= 24; i += 1) {
      mouse('move', Math.round(grab.x + (to.x - grab.x) * (i / 24)), Math.round(grab.y + (to.y - grab.y) * (i / 24)))
      await h.overlay.evaluate(() => window.companion.overlay.drag('move'))
      await sleep(16)
    }
    await h.overlay.evaluate(() => window.companion.overlay.drag('end'))
  }
  const area = (await h.info()).workArea
  const overlayState = () => h.overlay.evaluate(async () => {
    const { dock, peek, perch } = (await window.companion.state.snapshot()).data.state.overlay
    return { dock, peek, perch }
  })
  // 이 PC는 오른쪽에 둘째 모니터가 붙어 있어 왼쪽 끝(바깥 가장자리)으로 숨긴다.
  // 실제 커서는 화면 밖으로 못 나가므로, 캐릭터 가운데를 잡고 왼쪽 끝(x=0)까지 밀면 창이 절반쯤 넘어간다.
  await drag({ x: area.x, y: area.y + area.height - 200 })
  await sleep(900)
  result.docked = { ...(await overlayState()), bounds: await bounds(), area }
  await h.overlay.screenshot({ path: join(out, 'dock-hidden.png'), omitBackground: true })
  const bd = await bounds()
  const near = { x: area.x + 40, y: bd.y + bd.height * 0.5 }
  mouse('move', Math.round(near.x), Math.round(near.y))
  await sleep(1000)
  result.peeking = { ...(await overlayState()), bounds: await bounds() }
  await h.overlay.screenshot({ path: join(out, 'dock-peek.png'), omitBackground: true })
  mouse('move', Math.round(area.x + area.width / 2), Math.round(area.y + 300))
  await sleep(2600)
  result.afterAway = { ...(await overlayState()), bounds: await bounds() }
} finally {
  mouse('move', saved[0], saved[1])
  result.logs = h.logs.filter((line) => !/ log |\[CSM\]/.test(line))
  writeFileSync(join(out, 'feel.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 1))
  await h.close()
}
