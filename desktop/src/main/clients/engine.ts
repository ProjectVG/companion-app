import type { EngineHealth } from '../../shared/engine-types'
import type { Endpoint } from '../supervisor/process'

/** 지금 앱은 첫 캐릭터(리리아)하고만 대화한다. 여러 채팅방은 다음 단계다(characters.md 9절). */
export const CHARACTER_PATH = '/v1/characters/liria'

/** 엔진 HTTP 호출. 토큰이 필요하므로 main 프로세스만 쓴다. */
export class EngineClient {
  constructor(private readonly endpoint: Endpoint, private readonly timeoutMs = 30_000) {}

  get baseUrl(): string {
    return `http://127.0.0.1:${this.endpoint.port}`
  }

  get headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.endpoint.token}` }
  }

  /** 캐릭터의 상태. session_epoch는 캐릭터마다 다르다. */
  async health(): Promise<EngineHealth> {
    const response = await fetch(`${this.baseUrl}${CHARACTER_PATH}/health`, {
      headers: this.headers,
      signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok) throw new Error(`health_${response.status}`)
    return (await response.json()) as EngineHealth
  }

  async metrics(): Promise<unknown> {
    const response = await fetch(`${this.baseUrl}${CHARACTER_PATH}/metrics`, {
      headers: this.headers, signal: AbortSignal.timeout(this.timeoutMs),
    })
    if (!response.ok) throw new Error(`metrics_${response.status}`)
    return response.json()
  }

  conversation(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.post(`${CHARACTER_PATH}/conversation`, request)
  }

  control(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.post(`${CHARACTER_PATH}/control`, request)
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
