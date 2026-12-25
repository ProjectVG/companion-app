/** 놀러 가기 요청을 엔진의 L9 제어 요청으로 옮긴다. */
import { randomUUID } from 'node:crypto'
import type { AppError, Result } from '../../shared/ipc'
import type { PlacesState, PlaceState, Scenes, VisitRequest } from '../../shared/visit'
import type { Rooms } from '../rooms/rooms'

const refusals = (name: string): Record<string, string> => ({
  place_closed: '가게는 문을 닫았어요.',
  place_locked: `아직 ${name}네 집에는 갈 수 없어요.`,
  session_busy: '통화 중이에요.',
  world_off: '지금은 놀러 갈 수 없어요.',
})

export class Visit {
  constructor(private readonly hub: Pick<Rooms['primary'], 'control' | 'sendInVisit'>, private readonly scenes: () => Scenes,
    private readonly characterName: () => string = () => '') {}

  /**
   * 화면 확인용 고정(개발·E2E 전용). COMPANION_VISIT_FORCE에 JSON을 주면 엔진의 시계와 영업시간 대신
   * 그 상태를 쓴다. 예: {"light":"evening","sky":"rain","open":true,"present":true}.
   * 입장·행동·나가기는 엔진 없이 성공으로 답한다. 말하기는 엔진으로 간다. 행동(물건 누르기)은 "그 물건을 봤다"는
   * 말을 대신 보내 응답기(echo)의 답이 오는 흐름까지 확인할 수 있게 한다.
   */
  private forced(): (Partial<PlaceState> & { sky?: string | null }) | null {
    const raw = process.env.COMPANION_VISIT_FORCE
    if (!raw) return null
    try { return JSON.parse(raw) as Partial<PlaceState> & { sky?: string | null } } catch { return null }
  }

  private forcedPlace: 'shop' | 'home' = 'shop'

  async handle(request: VisitRequest): Promise<Result<unknown>> {
    const force = this.forced()
    if (force) {
      const state = (place: 'shop' | 'home'): PlaceState => ({ place, open: true, locked: false, present: true, asleep: false,
        light: 'day', morning: false, label: '책을 보는 중', where: null, ...force })
      switch (request.op) {
        case 'places':
          return { ok: true, data: { places: [state('shop'), state('home')], sky: force.sky ?? null } satisfies PlacesState }
        case 'enter':
          this.forcedPlace = request.place
          return { ok: true, data: { sessionId: 'forced', greeting: false } }
        case 'act': {
          await this.hub.sendInVisit(`${request.object}을(를) 봤어`, randomUUID(), this.forcedPlace)
          return { ok: true, data: { reacts: true } }
        }
        case 'leave': return { ok: true, data: { farewell: null } }
        default: break
      }
    }
    switch (request.op) {
      case 'scenes':
        return { ok: true, data: this.scenes() }
      case 'places':
        return this.control({ type: 'visit.places' }, 'visit.places', (data): PlacesState => {
          const weather = data.weather as { sky?: string } | string | null | undefined
          return { places: data.places as PlaceState[],
            sky: typeof weather === 'string' ? weather : weather?.sky ?? null }
        })
      case 'enter':
        return this.control({ type: 'session.start', kind: 'visit', place: request.place }, 'session.started',
          (data) => ({ sessionId: data.session_id as string, greeting: data.greeting === true }))
      case 'act':
        return this.control({ type: 'session.action', session_id: request.sessionId, object: request.object,
          verb: request.verb }, 'session.ack', (data) => ({ reacts: data.reacts === true }))
      case 'leave':
        return this.control({ type: 'session.end', session_id: request.sessionId }, 'session.ack',
          (data) => ({ farewell: (data.farewell as string | null) ?? null }))
      case 'say':
        return this.hub.sendInVisit(request.text, request.messageId, request.place)
    }
  }

  private async control<T>(request: Record<string, unknown>, expected: string,
    shape: (data: Record<string, unknown>) => T): Promise<Result<T>> {
    const result = await this.hub.control(request, expected)
    if (result.ok) return { ok: true, data: shape(result.data) }
    const message = refusals(this.characterName())[result.error.detail ?? '']
    const error: AppError = message ? { ...result.error, userMessage: message } : result.error
    return { ok: false, error }
  }
}
