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
  // 표정 세 개: 시각을 낮으로 고정하고 감정을 바꾼다.
  for (const [name, mood] of [['joy', 'joy'], ['sorry', 'dismay'], ['sleepy', 'sleepy'], ['neutral', 'neutral']]) {
    await h.overlay.evaluate(({ mood }) => window.__overlayProbe.override({ mood, hour: 14, activity: 'day_off', pointer: null }), { mood })
    await sleep(3200)
    await shot(`expr-${name}`)
  }
} finally {
  console.log(h.logs.filter((line) => !line.includes('info')).slice(0, 20).join('\n'))
  await h.close()
}
