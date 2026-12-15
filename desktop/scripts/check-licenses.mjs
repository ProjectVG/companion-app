// 설치본에 들어가는 npm·pip 의존성의 라이선스를 허용 목록으로 검사한다(GPL 계열 차단).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = (path) => fileURLToPath(new URL(path, import.meta.url))
const BLOCKED = /\b(A?GPL|LGPL|SSPL|CC-BY-NC)\b|GNU (Affero |Lesser )?General Public/i
const found = []

const lock = JSON.parse(readFileSync(at('../package-lock.json'), 'utf8'))
for (const [path, info] of Object.entries(lock.packages)) {
  if (!path || info.dev) continue
  const file = at(`../${path}/package.json`)
  if (!existsSync(file)) continue
  const meta = JSON.parse(readFileSync(file, 'utf8'))
  found.push({ kind: 'npm', name: meta.name, license: String(meta.license?.type ?? meta.license ?? '') })
}

const site = at('../build/python/Lib/site-packages')
if (existsSync(site)) {
  for (const dir of readdirSync(site).filter((name) => name.endsWith('.dist-info'))) {
    const meta = readFileSync(`${site}/${dir}/METADATA`, 'utf8').split('\n\n')[0]
    const lines = meta.split('\n').filter((line) => /^(License-Expression|License|Classifier: License ::)/.test(line))
    found.push({ kind: 'pip', name: dir.replace('.dist-info', ''), license: lines.join(' | ').slice(0, 200) })
  }
} else {
  console.log('build/python이 없어 pip 의존성은 검사하지 않았어요.')
}

const bad = found.filter((item) => !item.license || BLOCKED.test(item.license))
for (const item of bad) console.log(`${item.kind} ${item.name}: ${item.license || '(라이선스 표기 없음)'}`)
console.log(`${found.length}개 중 확인이 필요한 것 ${bad.length}개`)
process.exit(bad.length ? 1 : 0)
