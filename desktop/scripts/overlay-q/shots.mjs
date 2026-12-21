// 같이 있기 캡처: 표정·시선·말풍선·그림자를 PNG로 남긴다.
//   npm run build && node scripts/overlay-q/shots.mjs --pack <팩 폴더> --out <폴더> [--scale 1.5]
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { launch, sleep } from './harness.mjs'

const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, scale: { type: 'string' } } })
const out = resolve(values.out ?? 'q-out')
mkdirSync(out, { recursive: true })
const h = await launch({ pack: values.pack, out, scale: values.scale })
const tag = values.scale ? `@${values.scale}` : ''
const shot = (name) => h.overlay.screenshot({ path: join(out, `${name}${tag}.png`), omitBackground: true })
try {
  await sleep(2500)
  await shot('idle')
  // 표정: 시각을 낮으로 고정하고 감정을 바꾼다. 효과(만푸)는 짧게 나타나므로 바꾼 뒤 여러 시점에 찍는다.
  const frames = [0.8, 1.5, 2.4, 3.6]
  for (const [name, mood] of [['joy', 'joy'], ['sorry', 'dismay'], ['sleepy', 'sleepy'], ['neutral', 'neutral']]) {
    await h.overlay.evaluate(({ mood }) => window.__overlayProbe.override({ mood, hour: 14, activity: 'day_off', pointer: null }), { mood })
    let waited = 0
    for (const at of frames) {
      await sleep((at - waited) * 1000)
      waited = at
      await shot(`expr-${name}-${at}`)
    }
  }
  // 놀람: 앉은 창이 사라져 떨어질 때의 반응.
  await h.overlay.evaluate(() => window.__overlayProbe.override({ mood: 'neutral', hour: 14, activity: 'day_off', pointer: null }))
  await sleep(2500)
  await h.overlay.evaluate(() => window.__overlayProbe.react('startle'))
  await sleep(450)
  await shot('expr-surprise-0.45')
} finally {
  console.log(h.logs.filter((line) => !line.includes('info')).slice(0, 20).join('\n'))
  await h.close()
}
