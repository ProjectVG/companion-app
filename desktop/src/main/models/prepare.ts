/**
 * 검색 모델 준비(E10). 엔진의 fetch-models를 한 번 띄워 JSON 줄로 진행을 읽고 상태 저장소에 옮긴다.
 * 없는 원본을 내려받고(약 4.6GB) ONNX로 바꿔 <데이터 폴더>/models에 둔다. 중단하면 다음 실행이 이어 한다.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { ModelsState } from '../../shared/ipc'
import type { LaunchSpec } from '../supervisor/process'

/** 앱 기본 구성(onnx-mixed)이 쓰는 폴더. 엔진 search_models.PRECISIONS와 같아야 한다. */
const REQUIRED = ['bge-m3-int8', 'bge-reranker-v2-m3-fp32']

export function modelsReady(dir: string): boolean {
  return REQUIRED.every((folder) => ['model.onnx', 'tokenizer.json'].every((file) => existsSync(join(dir, folder, file))))
}

export interface PreparerOptions {
  dir: string
  launch: () => LaunchSpec
  publish: (state: ModelsState) => void
  stopTimeoutMs?: number
  onStderr?: (line: string) => void
}

export class ModelPreparer {
  private child: ChildProcessWithoutNullStreams | null = null
  private cancelled = false

  constructor(private readonly options: PreparerOptions) {
    this.options.publish(this.resting())
  }

  get running(): boolean {
    return this.child !== null
  }

  start(): void {
    if (this.child) return
    this.cancelled = false
    this.options.publish({ phase: 'preparing' })
    const spec = this.options.launch()
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd, env: { ...process.env, ...spec.env }, stdio: 'pipe', windowsHide: true,
    })
    this.child = child
    let outcome: ModelsState | null = null

    createInterface({ input: child.stdout }).on('line', (line) => {
      const message = parse(line)
      if (message?.event === 'progress' && !this.cancelled) {
        this.options.publish(message.stage === 'download'
          ? { phase: 'preparing', stage: 'download', done: Number(message.done), total: Number(message.total) }
          : { phase: 'preparing', stage: 'convert', done: Number(message.step), total: Number(message.steps) })
      } else if (message?.event === 'done') {
        outcome = this.resting()
      } else if (message?.event === 'fatal') {
        outcome = { phase: 'failed', code: String(message.code) }
      }
    })
    createInterface({ input: child.stderr }).on('line', (line) => this.options.onStderr?.(line))
    child.stdin.on('error', () => {})

    const finish = (fallback: string) => {
      if (this.child !== child) return
      this.child = null
      if (this.cancelled) this.options.publish(this.resting())
      else if (outcome?.phase === 'missing') this.options.publish({ phase: 'failed', code: 'failed' })
      else this.options.publish(outcome ?? { phase: 'failed', code: fallback })
    }
    child.once('error', () => finish('spawn_failed'))
    child.once('close', () => finish('failed'))
  }

  /** stdin을 닫으면 엔진이 바로 끝난다. 안 끝나면 강제로 끝낸다. */
  async cancel(): Promise<void> {
    const child = this.child
    if (!child) return
    this.cancelled = true
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()))
    child.stdin.end()
    const timer = setTimeout(() => child.kill(), this.options.stopTimeoutMs ?? 3000)
    await closed
    clearTimeout(timer)
  }

  private resting(): ModelsState {
    return { phase: modelsReady(this.options.dir) ? 'ready' : 'missing' }
  }
}

function parse(line: string): Record<string, unknown> | null {
  if (!line.startsWith('{')) return null
  try {
    return JSON.parse(line) as Record<string, unknown>
  } catch {
    return null
  }
}
