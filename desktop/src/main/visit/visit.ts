/** 놀러 가기 요청을 엔진의 L9 제어 요청으로 옮긴다. */
import type { AppError, Result } from '../../shared/ipc'
import type { PlacesState, PlaceState, Scenes, VisitRequest } from '../../shared/visit'
import type { EventHub } from '../hub/events'

const REFUSALS: Record<string, string> = {
  place_closed: '가게는 문을 닫았어요.',
  place_locked: '아직 서하네 집에는 갈 수 없어요.',
  session_busy: '통화 중이에요.',
  world_off: '지금은 놀러 갈 수 없어요.',
}

export class Visit {
  constructor(private readonly hub: EventHub, private readonly scenes: () => Scenes) {}

  async handle(request: VisitRequest): Promise<Result<unknown>> {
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
    const message = REFUSALS[result.error.detail ?? '']
    const error: AppError = message ? { ...result.error, userMessage: message } : result.error
    return { ok: false, error }
  }
}
