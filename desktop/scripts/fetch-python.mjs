// 설치본에 넣을 Python(python-build-standalone)을 받아 해시를 확인하고 build/python에 푼다.
// 해시는 python-runtime.json에 고정한다. 비어 있거나 다르면 풀지 않는다.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const at = (path) => fileURLToPath(new URL(path, import.meta.url))
const { url, sha256 } = JSON.parse(readFileSync(at('./python-runtime.json'), 'utf8'))
const archive = at('../build/python.tar.gz')

mkdirSync(at('../build'), { recursive: true })
if (!existsSync(archive)) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`download_failed: ${response.status}`)
  writeFileSync(archive, Buffer.from(await response.arrayBuffer()))
}
const actual = createHash('sha256').update(readFileSync(archive)).digest('hex')
if (actual !== sha256) {
  throw new Error(sha256 ? `sha256_mismatch: ${actual}`
    : `python-runtime.json의 sha256이 비어 있어요. 릴리스의 SHA256SUMS와 대조해 넣어 주세요. 받은 파일: ${actual}`)
}
rmSync(at('../build/python'), { recursive: true, force: true })
// 상대 이름으로 부른다. PATH의 tar가 GNU tar면 'D:'를 원격 호스트로 읽는다.
execFileSync('tar', ['-xzf', 'python.tar.gz'], { cwd: at('../build'), stdio: 'inherit' })
console.log('build/python 준비됨')
