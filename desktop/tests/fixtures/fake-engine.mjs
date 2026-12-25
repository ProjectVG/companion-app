// 관리 실행 규약만 흉내 내는 가짜 엔진. MODE로 실패 방식을 고른다.
import { spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'

const mode = process.env.MODE ?? 'ok'
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n')
if (process.env.MARK) appendFileSync(process.env.MARK, `${process.env.COMPANION_TOKEN}\n`)
if (mode === 'crash') process.exit(7)
if (mode === 'fatal') {
  emit({ event: 'fatal', code: 'migration_failed' })
  process.exit(6)
}
process.stdout.write('라이브러리 잡음\n')
if (mode !== 'silent') emit({ event: 'listening', port: 4321 })
if (mode === 'ok' || mode === 'stubborn') emit({ event: 'ready' })
if (mode === 'die-after-ready') {
  emit({ event: 'ready' })
  setTimeout(() => process.exit(9), 50)
}
if (mode === 'pipe-holder') {
  // 파이프를 물려받은 하위 프로세스가 남는 경우(close가 늦어진다).
  emit({ event: 'ready' })
  spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit', detached: true }).unref()
}
if (mode === 'stubborn' || mode === 'silent') setInterval(() => {}, 1000)
else process.stdin.on('end', () => process.exit(0)).resume()
