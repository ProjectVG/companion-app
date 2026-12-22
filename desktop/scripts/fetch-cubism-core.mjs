// Cubism Core를 렌더러 공개 폴더(git 제외)에 놓는다. 저장소에는 커밋하지 않는다.
//   node scripts/fetch-cubism-core.mjs --from <SDK>/Core/live2dcubismcore.min.js
//   node scripts/fetch-cubism-core.mjs --download --accept-license
// --download는 Live2D 사용권(https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html)에
// 사람이 동의한 뒤에만 쓴다. 파일 해시는 아래 목록에 고정하며, 새 판은 --sha256으로 확인해 더한다.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const URL_OFFICIAL = 'https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js'
const KNOWN = {
  '944988f1523c9f888afe3611b630121ff503ea6246971d2eeee76f45cbfb8004': 'Cubism 5 SDK for Web R3',
}

const { values } = parseArgs({
  options: {
    from: { type: 'string' },
    download: { type: 'boolean', default: false },
    'accept-license': { type: 'boolean', default: false },
    sha256: { type: 'string' },
  },
})

function fail(message) {
  console.error(message)
  process.exit(1)
}

let body
const from = values.from ?? process.env.CUBISM_CORE_PATH
if (from) {
  body = readFileSync(from)
} else if (values.download) {
  if (!values['accept-license']) fail('Live2D 사용권에 동의하면 --accept-license를 함께 주세요.')
  const response = await fetch(URL_OFFICIAL)
  if (!response.ok) fail(`받기 실패: HTTP ${response.status}`)
  body = Buffer.from(await response.arrayBuffer())
} else {
  fail('--from <파일> 또는 --download --accept-license 중 하나가 필요합니다.')
}

const hash = createHash('sha256').update(body).digest('hex')
const known = KNOWN[hash] ?? (values.sha256?.toLowerCase() === hash ? '직접 확인한 판' : null)
if (!known) fail(`알 수 없는 파일입니다(sha256 ${hash}). 출처를 확인한 뒤 --sha256으로 주세요.`)

const target = join(dirname(fileURLToPath(import.meta.url)), '..', 'vendor', 'renderer-public', 'live2dcubismcore.min.js')
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, body)
console.log(`${known} → ${target}`)
