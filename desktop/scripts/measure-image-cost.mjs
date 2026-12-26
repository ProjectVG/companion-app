// 그림 입력 요금 재기(docs/desktop/design/images.md 6절). 소유자가 자기 키로 한 번 돌린다. 요금이 청구된다.
//   $env:OPENAI_API_KEY="..."; npx electron scripts/measure-image-cost.mjs
// - 앱에 담긴 화풍 그림과 기준 얼굴로 프로필 한 장, selfie 한 장을 만든다.
// - 두 그림과 토큰 수, 어림 요금을 저장소 밖 폴더에 남긴다. 키는 환경 변수에서만 읽고 출력하지 않는다.
// - 보내는 것은 준비된 캐릭터(리리아)의 설정과 정해 둔 장면 한 문장뿐이다.
// 앱의 코드를 그대로 쓰려고 Electron으로 돈다. 창은 열지 않는다.
import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runnerImport } from 'vite'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const out = resolve(process.env.MIYOU_COST_OUT || join(tmpdir(), `miyou-image-cost-${stamp}`))
// 설치한 앱의 데이터를 건드리지 않는다.
app.setPath('userData', join(tmpdir(), 'miyou-image-cost-electron'))

async function main() {
  const inside = relative(repo, out)
  if (!inside.startsWith('..') && !isAbsolute(inside)) throw new Error('결과 폴더는 저장소 밖이어야 해요.')
  const key = process.env.OPENAI_API_KEY
  if (!key) throw new Error('환경 변수 OPENAI_API_KEY가 없어요.')
  const load = async (name) => (await runnerImport(fileURLToPath(new URL(`../src/main/images/${name}.ts`, import.meta.url)))).module
  const { openAiImages, imageUsd } = await load('provider')
  const { recipe, pickVariation, PURPOSES } = await load('recipe')
  const character = JSON.parse(readFileSync(join(repo, 'engine', 'characters', 'liria.json'), 'utf8'))
  const art = (...path) => readFileSync(join(repo, 'desktop', 'art', ...path))
  const subject = { appearance: character.appearance, outfit: character.outfit, age: null, personality: [], intro: '', mood: character.mood }
  const provider = openAiImages((url, init) => fetch(url, init))
  mkdirSync(out, { recursive: true })
  const results = []
  let total = 0

  async function make(name, purpose, materials) {
    const variation = pickVariation(PURPOSES[purpose].vary, subject.mood)
    const order = recipe(purpose, { subject, variation, style: art('style.jpg'), ...materials })
    console.log(`${name}: 만드는 중이에요(1~2분 걸릴 수 있어요)…`)
    const { image, usage } = await provider.generate(order, { key, signal: new AbortController().signal })
    writeFileSync(join(out, `${name}.png`), image)
    const usd = usage ? imageUsd(usage) : null
    total += usd ?? 0
    results.push({ name, purpose, size: order.size, quality: order.quality, inputImages: order.refs.length, usage, usd })
    // 한 장마다 남긴다. 다음 장이 실패해도 청구된 것은 확인할 수 있다.
    writeFileSync(join(out, 'result.json'), JSON.stringify({ results, totalUsd: total }, null, 2))
    console.log(usage
      ? `${name}: 글 입력 ${usage.textTokens} · 그림 입력 ${usage.imageTokens} · 출력 ${usage.outputTokens} 토큰, 약 $${usd.toFixed(4)}`
      : `${name}: 응답에 토큰 수가 없어요.`)
    return image
  }

  await make('portrait', 'portrait', { face: art('characters', 'liria.jpg') })
  await make('selfie', 'selfie', { face: art('characters', 'liria.jpg'), scene: '저택의 서고 창가에서 찻잔을 들고 있다.' })
  console.log(`합계 약 $${total.toFixed(4)} (${Math.round(total * 1350)}원)\n결과 폴더: ${out}`)
}

app.whenReady().then(main).then(() => app.exit(0), (error) => {
  // 키와 응답 본문은 찍지 않는다.
  console.error(error?.kind ? `실패: ${error.kind}${error.status ? ` (HTTP ${error.status})` : ''}` : `실패: ${error.message}`)
  app.exit(1)
})
