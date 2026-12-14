import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProcessSupervisor, type Status, type SupervisorOptions } from '../../src/main/supervisor/process'

const FAKE = fileURLToPath(new URL('../fixtures/fake-engine.mjs', import.meta.url))

let dir: string
let running: ProcessSupervisor[] = []

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'supervisor-')) })
afterEach(async () => {
  await Promise.all(running.map((supervisor) => supervisor.stop()))
  running = []
  rmSync(dir, { recursive: true, force: true })
})

function make(mode: string, options: Partial<SupervisorOptions> = {}) {
  const mark = join(dir, 'starts')
  const supervisor = new ProcessSupervisor({
    launch: () => ({ command: process.execPath, args: [FAKE], env: { MODE: mode, MARK: mark } }),
    restartDelaysMs: [10, 10, 10],
    ...options,
  })
  running.push(supervisor)
  const seen: Status[] = []
  supervisor.on('status', (status) => seen.push(status))
  const until = (phase: Status['phase']) => new Promise<Status>((resolve) => {
    if (supervisor.status.phase === phase) return resolve(supervisor.status)
    const listen = (status: Status) => {
      if (status.phase !== phase) return
      supervisor.off('status', listen)
      resolve(status)
    }
    supervisor.on('status', listen)
  })
  const tokens = () => readFileSync(mark, 'utf8').trim().split('\n')
  return { supervisor, seen, until, tokens }
}

describe('ProcessSupervisor', () => {
  it('listening 줄로 포트를, ready 줄로 준비를 알고 stdin을 닫아 끝낸다', async () => {
    const { supervisor, seen, until, tokens } = make('ok')
    supervisor.start()
    const ready = await until('ready')
    expect(ready.endpoint).toEqual({ port: 4321, token: tokens()[0] })
    expect(tokens()[0]).toMatch(/^[0-9a-f]{64}$/)
    await supervisor.stop()
    expect(seen.map((status) => status.phase)).toEqual(['starting', 'warming', 'ready', 'stopping', 'stopped'])
  })

  it('세 번 다시 띄운 뒤 failed가 되고 토큰은 실행마다 다르다', async () => {
    const { supervisor, until, tokens } = make('crash')
    supervisor.start()
    expect((await until('failed')).detail).toBe('exit_7')
    expect(tokens()).toHaveLength(4)
    expect(new Set(tokens()).size).toBe(4)
  })

  it('ready 뒤에 죽어도 다시 띄운다', async () => {
    const { supervisor, until, tokens } = make('die-after-ready')
    supervisor.start()
    await until('crashed')
    await until('ready')
    expect(tokens().length).toBeGreaterThanOrEqual(2)
  })

  it('시한 안에 준비되지 않으면 죽이고 start_timeout을 남긴다', async () => {
    const { supervisor, until } = make('silent', { startTimeoutMs: 300, restartDelaysMs: [] })
    supervisor.start()
    expect((await until('failed')).detail).toBe('start_timeout')
  })

  it('stdin을 닫아도 안 끝나면 강제 종료한다', async () => {
    const { supervisor, until } = make('stubborn', { stopTimeoutMs: 300 })
    supervisor.start()
    await until('ready')
    const pid = supervisor.pid!
    await supervisor.stop()
    expect(() => process.kill(pid, 0)).toThrow()
  })

  it('실행 파일이 없으면 failed', async () => {
    const supervisor = new ProcessSupervisor({
      launch: () => ({ command: join(dir, 'no-such.exe'), args: [] }),
      restartDelaysMs: [],
    })
    running.push(supervisor)
    const failed = new Promise<Status>((resolve) =>
      supervisor.on('status', (status) => status.phase === 'failed' && resolve(status)))
    supervisor.start()
    expect((await failed).detail).toBe('spawn_failed')
  })
})
