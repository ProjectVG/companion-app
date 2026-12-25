/**
 * 그림 만들기의 공통 규칙(docs/desktop/design/images.md 7절): 같은 대상은 한 번에 하나, 취소,
 * 실패 종류, 사용량 기록. 자동 재시도는 없다. 로그에는 용도, 크기, 토큰 수, 실패 종류만 남긴다.
 */
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import type { ImageUsage, PortraitError } from '../../shared/portrait'
import { ImageFailure, imageUsd, type ImageOrder, type ImageProvider, type Usage } from './provider'
import type { Purpose } from './recipe'

export interface JobDeps {
  loadKey(): Promise<string | null>
  provider: ImageProvider
  /** 그림 한 장을 받았다. */
  used(usage: Usage | null): void
  /** 그 대상의 생성 상태가 바뀌었다. */
  changed(key: string): void
  log(event: 'image.failed', detail: { purpose: Purpose; kind: PortraitError; status: number }): void
  log(event: 'image.usage', detail: Usage & { purpose: Purpose; size: string }): void
}

export interface Job {
  /** 취소되지 않았는가. 아니면 늦게 온 결과를 버린다. */
  current(): boolean
  /** 그림 한 장. 그사이 취소됐으면 null. */
  generate(order: ImageOrder): Promise<Buffer | null>
}

export class ImageJobs {
  private readonly running = new Map<string, AbortController>()
  private readonly errors = new Map<string, PortraitError>()

  constructor(private readonly deps: JobDeps) {}

  busy(key: string): boolean {
    return this.running.has(key)
  }

  error(key: string): PortraitError | null {
    return this.errors.get(key) ?? null
  }

  fail(key: string, kind: PortraitError): void {
    this.errors.set(key, kind)
  }

  clearError(key: string): void {
    this.errors.delete(key)
  }

  cancel(key: string): void {
    this.running.get(key)?.abort()
    this.running.delete(key)
    this.errors.delete(key)
  }

  cancelAll(): void {
    for (const key of [...this.running.keys()]) this.cancel(key)
    this.errors.clear()
  }

  /** 같은 대상이 도는 중이면 아무것도 하지 않는다. 자리는 첫 await 전에 잡는다. */
  async run(key: string, purpose: Purpose, task: (job: Job) => Promise<void>): Promise<void> {
    if (this.running.has(key)) return
    const controller = new AbortController()
    this.running.set(key, controller)
    const current = () => this.running.get(key) === controller
    const job: Job = {
      current,
      generate: async (order) => {
        const secret = await this.deps.loadKey()
        if (!current()) return null
        if (!secret) throw new ImageFailure('key')
        this.deps.changed(key)
        const { image, usage } = await this.deps.provider.generate(order, { key: secret, signal: controller.signal })
        // 버리게 된 결과도 청구되므로 먼저 남긴다.
        this.deps.used(usage)
        if (usage) this.deps.log('image.usage', { purpose, size: order.size, ...usage })
        return current() ? image : null
      },
    }
    try {
      await task(job)
    } catch (error) {
      if (!current()) return
      const failure = error instanceof ImageFailure ? error : new ImageFailure('failed')
      this.errors.set(key, failure.kind)
      // 지시문·키·응답 본문은 남기지 않는다.
      this.deps.log('image.failed', { purpose, kind: failure.kind, status: failure.status })
    } finally {
      if (current()) {
        this.running.delete(key)
        this.deps.changed(key)
      }
    }
  }
}

interface Month { images: number; priced: number; textTokens: number; imageTokens: number; outputTokens: number }

const KEEP_MONTHS = 12

/** 달마다의 장수와 토큰 수. 요금은 읽을 때 단가로 계산한다. */
export class UsageLedger {
  constructor(private readonly path: string, private readonly now: () => Date = () => new Date()) {}

  add(usage: Usage | null): void {
    const months = this.read()
    const key = this.month()
    const month = months[key] ?? { images: 0, priced: 0, textTokens: 0, imageTokens: 0, outputTokens: 0 }
    month.images += 1
    if (usage) {
      month.priced += 1
      month.textTokens += usage.textTokens
      month.imageTokens += usage.imageTokens
      month.outputTokens += usage.outputTokens
    }
    months[key] = month
    const kept = Object.fromEntries(Object.entries(months).sort(([a], [b]) => a.localeCompare(b)).slice(-KEEP_MONTHS))
    try {
      writeFileSync(`${this.path}.tmp`, JSON.stringify(kept))
      renameSync(`${this.path}.tmp`, this.path)
    } catch {
      // 기록 실패로 그림을 버리지 않는다.
    }
  }

  /** 이번 달. 토큰 수를 한 번도 받지 못했으면 요금은 null. */
  summary(): ImageUsage {
    const month = this.read()[this.month()]
    return { images: month?.images ?? 0, usd: month?.priced ? imageUsd(month) : null }
  }

  clear(): void {
    rmSync(this.path, { force: true })
  }

  private month(): string {
    const at = this.now()
    return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}`
  }

  private read(): Record<string, Month> {
    try {
      return JSON.parse(readFileSync(this.path, 'utf8')) as Record<string, Month>
    } catch {
      return {}
    }
  }
}
