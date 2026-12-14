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

export interface SupervisorOptions {
  /** 실행마다 부른다. */
  launch: () => LaunchSpec
  startTimeoutMs?: number
  stopTimeoutMs?: number
  restartDelaysMs?: number[]
  /** 이 시간 이상 ready로 있었으면 재시작 횟수를 다시 센다. */
  stableAfterMs?: number
  onStderr?: (line: string) => void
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
      const exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
      child.stdin.end()
      const timer = setTimeout(() => this.kill(child), this.options.stopTimeoutMs ?? 5000)
      await exited
      clearTimeout(timer)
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

    const timeout = this.timer(() => {
      this.current = { ...this.current, detail: 'start_timeout' }
      this.kill(child)
    }, this.options.startTimeoutMs ?? 60_000)

    createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.child !== child || this.stopping) return
      const message = parseLine(line)
      if (message?.event === 'listening' && typeof message.port === 'number') {
        this.set({ phase: 'warming', endpoint: { port: message.port, token } })
      } else if (message?.event === 'ready' && this.current.endpoint) {
        this.clear(timeout)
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
      if (this.child !== child) return
      this.child = null
      if (!this.stopping) this.crashed(this.current.detail === 'start_timeout' ? 'start_timeout' : detail)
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
    // 하위 프로세스까지 끝낸다.
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true })
    } else {
      child.kill('SIGKILL')
    }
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

function parseLine(line: string): { event?: unknown; port?: unknown } | null {
  if (!line.startsWith('{')) return null
  try {
    return JSON.parse(line) as { event?: unknown; port?: unknown }
  } catch {
    return null
  }
}
