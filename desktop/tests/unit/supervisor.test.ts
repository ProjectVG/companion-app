import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cleanupOrphan, recordEngine } from '../../src/main/supervisor/orphan'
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

  it('시작할 수 없다고 알린 엔진은 저절로 다시 띄우지 않고, 다시 시도하면 띄운다', async () => {
    const { supervisor, until, tokens } = make('fatal')
    supervisor.start()
    expect((await until('failed')).detail).toBe('migration_failed')
    await new Promise((resolve) => setTimeout(resolve, 200))     // 다시 띄우기 간격(10ms)보다 길게.
    expect(tokens()).toHaveLength(1)
    supervisor.start()      // 화면의 "다시 시도"가 부르는 것.
    await until('starting')
    await until('failed')
    expect(tokens()).toHaveLength(2)
  })

  it('ready 뒤에 죽어도 다시 띄운다', async () => {
    const { supervisor, until, tokens } = make('die-after-ready')
    supervisor.start()
    await until('crashed')
    await until('ready')
    expect(tokens().length).toBeGreaterThanOrEqual(2)
  })

  it('시한 안에 준비되지 않으면 죽이고 start_timeout을 남긴다', async () => {
    const delays: string[] = []
    const { supervisor, until } = make('silent', { startTimeoutMs: 300, slowStartMs: 50, restartDelaysMs: [],
      onStartDelay: (info) => delays.push(`${info.stage}:${info.timedOut}`) })
    supervisor.start()
    expect((await until('failed')).detail).toBe('start_timeout')
    expect(delays).toEqual(['spawned:false', 'spawned:true'])
    // 다시 시도: 실패한 뒤에도 start가 새로 띄운다.
    supervisor.start()
    expect(supervisor.status.phase).toBe('starting')
  })

  it('stdin을 닫아도 안 끝나면 강제 종료한다', async () => {
    const { supervisor, until } = make('stubborn', { stopTimeoutMs: 300 })
    supervisor.start()
    await until('ready')
    const pid = supervisor.pid!
    await supervisor.stop()
    expect(() => process.kill(pid, 0)).toThrow()
  })

  it('강제 종료도 안 들으면 stuck을 알리고 끝내기를 마친다', async () => {
    const forced: string[] = []
    let survivor = 0
    const { supervisor, until } = make('stubborn', {
      stopTimeoutMs: 100, kill: (pid) => { survivor = pid }, onForcedStop: (path) => forced.push(path),
    })
    supervisor.start()
    await until('ready')
    await supervisor.stop()
    expect(forced).toEqual(['stuck'])
    expect(supervisor.status.phase).toBe('stopped')
    expect(supervisor.pid).toBeUndefined()
    process.kill(survivor, 'SIGKILL')
  }, 15_000)

  it('하위 프로세스가 파이프를 물고 있어도 엔진이 끝나면 끝낸다', async () => {
    const { supervisor, until } = make('pipe-holder', { stopTimeoutMs: 2000 })
    supervisor.start()
    await until('ready')
    const started = Date.now()
    await supervisor.stop()
    expect(Date.now() - started).toBeLessThan(2000)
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

describe('남은 엔진 정리', () => {
  /** 지난 실행이 남긴 것처럼, 종료 요청을 무시하는 프로세스를 띄우고 기록한다. */
  async function leftover(dataDir: string) {
    const child = spawn(process.execPath, [FAKE, 'companion_engine', 'serve', '--data-dir', dataDir],
      { env: { ...process.env, MODE: 'stubborn' }, stdio: 'pipe' })
    await new Promise((resolve) => child.stdout.once('data', resolve))
    const file = join(dir, 'engine-process.json')
    recordEngine(file, { pid: child.pid!, port: 1 })
    return { child, file }
  }

  it('앱 시작 때 남아 있는 우리 엔진을 끝낸다', async () => {
    const dataDir = join(dir, 'engine')
    const { child, file } = await leftover(dataDir)
    const exited = new Promise((resolve) => child.once('exit', resolve))
    expect(await cleanupOrphan(file, dataDir)).toEqual({ found: 'killed', pid: child.pid, listening: false })
    await exited
    expect(existsSync(file)).toBe(false)
  }, 30_000)

  it('PID가 다른 프로그램의 것이면 건드리지 않는다', async () => {
    const { child, file } = await leftover(join(dir, 'someone-else'))
    try {
      expect(await cleanupOrphan(file, join(dir, 'engine'))).toEqual({ found: 'other', pid: child.pid })
      expect(() => process.kill(child.pid!, 0)).not.toThrow()
    } finally {
      child.kill('SIGKILL')
    }
  }, 30_000)

  it('기록이 없거나 이미 끝난 PID면 할 일이 없다', async () => {
    const file = join(dir, 'engine-process.json')
    expect(await cleanupOrphan(file, dir)).toEqual({ found: 'none' })
    const done = spawn(process.execPath, ['-e', ''])
    await new Promise((resolve) => done.once('exit', resolve))
    recordEngine(file, { pid: done.pid! })
    expect(await cleanupOrphan(file, dir)).toEqual({ found: 'none' })
    expect(existsSync(file)).toBe(false)
  })
})
