// 시선 따라가기(O1)와 구석에서 얼굴 내밀기(O4) 확인. 실제 커서는 쓰지 않고 메인의 가짜 커서에 좌표를 넣는다.
//   npm run build && node scripts/overlay-q/feel.mjs --pack <팩 폴더> --out <폴더>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { launch, quietArea, sleep } from './harness.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' } } })
const out = resolve(values.out ?? 'q-out')
mkdirSync(out, { recursive: true })
const result = {}
const WORK = quietArea()
const h = await launch({ pack: values.pack, out, settings: { overlayPosition: { x: WORK.x + 300, y: WORK.y + 400 }, overlayScale: 0.9 } })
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
    await h.cursor(x, y)
    await sleep(900)
    const p = await params()
    result.gaze[name] = { gaze_x: +p.gaze_x.toFixed(2), gaze_y: +p.gaze_y.toFixed(2), head_x: +p.head_x.toFixed(1), head_y: +p.head_y.toFixed(1) }
    await h.overlay.screenshot({ path: join(out, `gaze-${name}.png`), omitBackground: true })
  }
  // 부드러움: 오른쪽 → 왼쪽으로 커서가 튀었을 때 시선이 따라가는 곡선(0.1초 간격).
  await h.cursor(spots.right[0], spots.right[1])
  await sleep(1200)
  await h.cursor(spots.left[0], spots.left[1])
  const curve = []
  for (let i = 0; i < 14; i += 1) {
    const p = await params()
    curve.push([+p.gaze_x.toFixed(2), +p.head_x.toFixed(1)])
    await sleep(100)
  }
  result.gazeCurve = { note: '[gaze_x, head_x] 100ms 간격. 커서는 오른쪽(+)에서 왼쪽(-)으로 한 번에 옮김', curve }

  // 2) 구석: 오른쪽 가장자리 밖으로 끌어 넣어 숨긴다 → 커서가 다가오면 내밀고, 멀어지면 다시 숨는다.
  const drag = async (to) => {
    const bb = await bounds()
    await h.drag({ x: bb.x + bb.width / 2, y: bb.y + bb.height * 0.6 }, to)
  }
  const area = (await h.info()).workArea
  const overlayState = () => h.overlay.evaluate(async () => {
    const { dock, peek, perch } = (await window.companion.state.snapshot()).data.state.overlay
    return { dock, peek, perch }
  })
  // 시험 모니터의 안쪽 변(다른 모니터와 붙은 변)은 숨는 자리가 아니다. 바깥 변으로 캐릭터 가운데를 밀어 넣는다.
  const outer = h.area.x === 0 ? 'left' : 'right'
  const edgeX = outer === 'left' ? area.x : area.x + area.width - 1
  await drag({ x: edgeX, y: area.y + area.height - 200 })
  await sleep(900)
  result.docked = { ...(await overlayState()), bounds: await bounds(), area }
  await h.overlay.screenshot({ path: join(out, 'dock-hidden.png'), omitBackground: true })
  const bd = await bounds()
  const near = { x: outer === 'left' ? area.x + 40 : area.x + area.width - 40, y: bd.y + bd.height * 0.5 }
  await h.cursor(near.x, near.y)
  await sleep(1000)
  result.peeking = { ...(await overlayState()), bounds: await bounds() }
  await h.overlay.screenshot({ path: join(out, 'dock-peek.png'), omitBackground: true })
  await h.cursor(area.x + area.width / 2, area.y + 300)
  await sleep(2600)
  result.afterAway = { ...(await overlayState()), bounds: await bounds() }
} finally {
  result.logs = h.logs.filter((line) => !/ log |\[CSM\]/.test(line))
  writeFileSync(join(out, 'feel.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 1))
  await h.close()
}
