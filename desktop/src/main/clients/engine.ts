import type { EngineHealth } from '../../shared/engine-types'
import type { Endpoint } from '../supervisor/process'

/** 엔진 HTTP 호출. 토큰이 필요하므로 main 프로세스만 쓴다. 대화·설정·기억은 캐릭터마다 주소가 다르다(engine-api.md 7절). */
export class EngineClient {
  /** 캐릭터의 요청 주소 앞부분. */
  readonly path: string

  constructor(private readonly endpoint: Endpoint, characterId: string, private readonly timeoutMs = 30_000) {
    this.path = `/v1/characters/${characterId}`
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.endpoint.port}`
  }

  get headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.endpoint.token}` }
  }

  /** 캐릭터의 상태. session_epoch는 캐릭터마다 다르다. */
  async health(): Promise<EngineHealth> {
    const response = await fetch(`${this.baseUrl}${this.path}/health`, {
      headers: this.headers,
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok) throw new Error(`health_${response.status}`)
    return (await response.json()) as EngineHealth
  }

  async metrics(): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${this.path}/metrics`, {
      headers: this.headers, signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok) throw new Error(`metrics_${response.status}`)
    return response.json()
  }

  conversation(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.post(`${this.path}/conversation`, request)
  }

  control(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.post(`${this.path}/control`, request)
  }

  /** 모든 캐릭터에 걸친 요청. */
  roster(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.post('/v1/roster', request)
  }

  /** 거부(400)도 본문을 돌려준다. 전송·저장 실패는 던진다. */
  private async post(path: string, request: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await fetch(this.baseUrl + path, {
      method: 'POST',
      headers: { ...this.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ v: 1, ...request }),
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok && response.status !== 400) throw new Error(`engine_${response.status}`)
    return (await response.json()) as Record<string, unknown>
  }
}
