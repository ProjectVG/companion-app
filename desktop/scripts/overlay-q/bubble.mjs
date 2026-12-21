// 말풍선이 작업 영역 밖으로 잘리지 않는지 확인한다: 창을 가장자리에 걸쳐 놓고 말풍선의 화면 좌표를 잰다.
//   npm run build && node scripts/overlay-q/bubble.mjs --pack <팩 폴더> --out <폴더>
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { launch, sleep } from './harness.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' } } })
const out = resolve(values.out ?? 'q-out')
mkdirSync(out, { recursive: true })
const h = await launch({ pack: values.pack, out })
const place = (bounds) => h.app.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()
  .find((w) => w.webContents.getURL().includes('/overlay/'))?.setBounds(bounds), bounds)
const area = h.area
const cases = [
  ['inside', { x: area.x + 300, y: area.y + 300 }],
  ['left-edge', { x: area.x - 190 }],
  ['right-edge', { x: area.x + area.width - 230 }],
  ['top-edge', { y: area.y }],
  ['top-left', { x: area.x, y: area.y }],
  ['peek-left', { x: area.x - 144 }],
  ['peek-right', { x: area.x + area.width - 276 }],
  ['bottom-edge', { y: area.y + area.height - 470 }],
]
let failed = 0
try {
  await sleep(2000)
  const info = await h.info()
  const size = { width: info.bounds.width, height: info.bounds.height }
  await h.overlay.evaluate(() => window.__overlayProbe.override({ mood: 'joy', hour: 14, activity: 'day_off', pointer: null }))
  for (const [name, at] of cases) {
    await place({ ...size, x: area.x + 300, y: area.y + 300, ...at })
    await sleep(900)
    const result = await h.overlay.evaluate(() => {
      const box = document.querySelector('.bubble')?.getBoundingClientRect()
      const screenInfo = window.screen
      return box && { mode: document.querySelector('.bubble').dataset.side ?? 'above', left: box.left + window.screenX, right: box.right + window.screenX,
        top: box.top + window.screenY, bottom: box.bottom + window.screenY,
        area: { l: screenInfo.availLeft, t: screenInfo.availTop, r: screenInfo.availLeft + screenInfo.availWidth, b: screenInfo.availTop + screenInfo.availHeight } }
    })
    const ok = !!result && result.left >= result.area.l && result.right <= result.area.r && result.top >= result.area.t && result.bottom <= result.area.b
    if (!ok) failed += 1
    console.log(name, ok ? 'OK' : 'CUT', JSON.stringify(result))
    await h.overlay.screenshot({ path: join(out, `bubble-${name}.png`), omitBackground: true })
  }
} finally {
  await h.close()
}
process.exit(failed ? 1 : 0)
