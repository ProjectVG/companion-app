/**
 * 관리 실행 공통 수명(architecture.md 5.1): 토큰·포트 0으로 띄우고, stdout JSON 줄로 포트와 준비를
 * 확인하고, 비정상 종료는 간격을 두고 다시 띄운다. 끝낼 때는 stdin을 닫고 기다린 뒤 강제 종료한다.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createInterface } from 'node:readline'
import type { EnginePhase } from '../../shared/ipc'

export interface LaunchSpec {
  command: string
  args: string[]
  env?: NodeJS.ProcessEnv
  cwd?: string
}

export interface ProcessInfo {
  pid: number
  port?: number
}

/** 하위 프로세스까지 끝낸다. */
export function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { windowsHide: true, timeout: 5000 })
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // 이미 끝났다.
    }
  }
}

export interface SupervisorOptions {
  /** 실행마다 부른다. */
  launch: () => LaunchSpec
  startTimeoutMs?: number
  /** 이 시간이 지나도 준비되지 않으면 어디까지 왔는지 알린다. */
  slowStartMs?: number
  /** spawned: 첫 줄(listening)을 못 받았다. listening: 받았지만 ready가 아니다. */
  onStartDelay?: (info: { stage: 'spawned' | 'listening'; ms: number; timedOut: boolean }) => void
  /** 주면 {"event":"loading"} 줄마다 이 시한을 새로 잰다(R0 결정 6). startTimeoutMs가 전체 상한이 된다. */
  progressTimeoutMs?: number
  stopTimeoutMs?: number
  restartDelaysMs?: number[]
  /** 이 시간 이상 ready로 있었으면 재시작 횟수를 다시 센다. */
  stableAfterMs?: number
  onStderr?: (line: string) => void
  /** 뜬 프로세스를 알린다. 끝난 것을 확인하면 null. */
  onProcess?: (info: ProcessInfo | null) => void
  /** stdin을 닫는 것만으로 끝나지 않았을 때. stuck은 강제 종료 뒤에도 남은 것. */
  onForcedStop?: (path: 'killed' | 'stuck', pid: number) => void
  /** 강제 종료 방법(시험용). */
  kill?: (pid: number) => void
}

export interface Endpoint {
  port: number
  token: string
}

export interface Status {
  phase: EnginePhase
  endpoint: Endpoint | null
  detail?: string
}

export class ProcessSupervisor extends EventEmitter<{ status: [Status] }> {
  private child: ChildProcessWithoutNullStreams | null = null
  private current: Status = { phase: 'stopped', endpoint: null }
  private restarts = 0
  private timers = new Set<NodeJS.Timeout>()
  private stopping = false
  private readyAt = 0

  constructor(private readonly options: SupervisorOptions) {
    super()
  }

  get status(): Status {
    return this.current
  }

  get pid(): number | undefined {
    return this.child?.pid
  }

  start(): void {
    if (this.child || this.stopping) return
    this.clearTimers()
    this.restarts = 0
    this.launch()
  }

  async stop(): Promise<void> {
    this.stopping = true
    this.clearTimers()
    const child = this.child
    if (child) {
      this.set({ phase: 'stopping', endpoint: null })
      // close는 하위 프로세스가 파이프를 물고 있으면 오지 않으므로 exit를 본다. 어느 단계든 시한이 있다.
      const exited = new Promise<boolean>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) resolve(true)
        child.once('exit', () => resolve(true))
        child.once('error', () => resolve(true))
      })
      const within = (ms: number) => {
        let timer: NodeJS.Timeout | undefined
        const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ms) })
        return Promise.race([exited, late]).finally(() => clearTimeout(timer))
      }
      child.stdin.end()
      if (!(await within(this.options.stopTimeoutMs ?? 5000))) {
        this.kill(child)
        const gone = await within(3000)
        this.options.onForcedStop?.(gone ? 'killed' : 'stuck', child.pid!)
      }
      // 남은 프로세스가 있어도 앱 종료와 다음 실행을 막지 않는다. 기록이 남아 다음 시작에 정리한다.
      if (this.child === child) this.child = null
    }
    this.set({ phase: 'stopped', endpoint: null })
    this.stopping = false
  }

  private launch(): void {
    // 토큰은 실행마다 새로 만든다.
    const token = randomBytes(32).toString('hex')
    const spec = this.options.launch()
    this.readyAt = 0
    this.set({ phase: 'starting', endpoint: null })
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: { ...process.env, ...spec.env, COMPANION_TOKEN: token },
      stdio: 'pipe',
      windowsHide: true,
    })
    this.child = child
    const pid = child.pid
    if (pid !== undefined) this.options.onProcess?.({ pid })
    child.once('exit', () => {
      // 새 프로세스가 이미 떴으면 그 기록을 지우지 않는다.
      if (this.child === child || this.child === null) this.options.onProcess?.(null)
    })

    const startedAt = Date.now()
    const delayed = (timedOut: boolean) => this.options.onStartDelay?.({
      stage: this.current.phase === 'warming' ? 'listening' : 'spawned', ms: Date.now() - startedAt, timedOut })
    const slow = this.timer(() => delayed(false), this.options.slowStartMs ?? 10_000)
    const timeout = this.timer(() => {
      delayed(true)
      this.current = { ...this.current, detail: 'start_timeout' }
      this.kill(child)
    }, this.options.startTimeoutMs ?? 60_000)

    let fatal = ''
    let progress: NodeJS.Timeout | undefined
    const watchProgress = () => {
      const ms = this.options.progressTimeoutMs
      if (ms === undefined || this.readyAt) return
      if (progress) this.clear(progress)
      progress = this.timer(() => {
        this.current = { ...this.current, detail: 'start_timeout' }
        this.kill(child)
      }, ms)
    }

    createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.child !== child || this.stopping) return
      const message = parseLine(line)
      if (message?.event === 'loading') watchProgress()
      if (message?.event === 'fatal') {
        // 다시 띄워도 같은 결과다(그래픽 메모리 부족 등).
        fatal = typeof message.code === 'string' ? message.code : 'fatal'
        return
      }
      if (message?.event === 'listening' && typeof message.port === 'number') {
        watchProgress()
        if (pid !== undefined) this.options.onProcess?.({ pid, port: message.port })
        this.set({ phase: 'warming', endpoint: { port: message.port, token } })
      } else if (message?.event === 'ready' && this.current.endpoint) {
        this.clear(timeout)
        this.clear(slow)
        if (progress) this.clear(progress)
        this.readyAt = Date.now()
        this.set({ phase: 'ready', endpoint: this.current.endpoint })
      }
    })
    createInterface({ input: child.stderr }).on('line', (line) => this.options.onStderr?.(line))
    child.stdin.on('error', () => {})

    let settled = false
    const gone = (detail: string) => {
      if (settled) return
      settled = true
      this.clear(timeout)
      this.clear(slow)
      if (progress) this.clear(progress)
      if (this.child !== child) return
      this.child = null
      if (fatal && !this.stopping) this.set({ phase: 'failed', endpoint: null, detail: fatal })
      else if (!this.stopping) this.crashed(this.current.detail === 'start_timeout' ? 'start_timeout' : detail)
    }
    child.once('error', () => gone('spawn_failed'))
    child.once('close', (code, signal) => gone(`exit_${code ?? signal}`))
  }

  private crashed(detail: string): void {
    const delays = this.options.restartDelaysMs ?? [1000, 4000, 15000]
    if (this.readyAt && Date.now() - this.readyAt >= (this.options.stableAfterMs ?? 60_000)) this.restarts = 0
    const delay = delays[this.restarts]
    if (delay === undefined) {
      this.set({ phase: 'failed', endpoint: null, detail })
      return
    }
    this.restarts += 1
    this.set({ phase: 'crashed', endpoint: null, detail })
    this.timer(() => this.launch(), delay)
  }

  private kill(child: ChildProcessWithoutNullStreams): void {
    if (child.exitCode !== null || child.pid === undefined) return
    ;(this.options.kill ?? killTree)(child.pid)
  }

  private set(next: Status): void {
    this.current = next
    this.emit('status', next)
  }

  private timer(run: () => void, ms: number): NodeJS.Timeout {
    const handle = setTimeout(() => {
      this.timers.delete(handle)
      run()
    }, ms)
    this.timers.add(handle)
    return handle
  }

  private clear(handle: NodeJS.Timeout): void {
    clearTimeout(handle)
    this.timers.delete(handle)
  }

  private clearTimers(): void {
    for (const handle of this.timers) clearTimeout(handle)
    this.timers.clear()
  }
}

function parseLine(line: string): { event?: unknown; port?: unknown; code?: unknown } | null {
  if (!line.startsWith('{')) return null
  try {
    return JSON.parse(line) as { event?: unknown; port?: unknown; code?: unknown }
  } catch {
    return null
  }
}
