/** 통화 기록은 캐릭터마다 있어 모아서 최근 것부터 보인다. 읽지 못한 것을 "통화한 적 없음"으로 보이지 않는다. */
import type { CallEntry, CallList } from '../../shared/call'
import type { AppError, Result } from '../../shared/ipc'
import type { Room } from '../../shared/rooms'

const LIMIT = 100
const unavailable: AppError = { code: 'engine_unavailable', retryable: true, userMessage: '연결되지 않았어요. 잠시 후 다시 시도해 주세요.', action: 'retry' }

/** read는 그 방의 엔진에 묻는다. 이어지지 않은 방이면 undefined. */
export async function collectCalls(
  rooms: readonly Pick<Room, 'id' | 'ok'>[],
  read: (roomId: string, limit: number) => Promise<Result<Record<string, unknown>>> | undefined,
): Promise<Result<CallList>> {
  const results = await Promise.all(rooms.map(async (room) => ({ id: room.id, result: room.ok ? await read(room.id, LIMIT) : undefined })))
  const calls: CallEntry[] = []
  const unread: string[] = []
  let error: AppError | undefined
  for (const { id, result } of results) {
    if (result?.ok) calls.push(...(result.data.calls as CallEntry[]).map((call) => ({ ...call, roomId: id })))
    else {
      unread.push(id)
      error ??= result?.error
    }
  }
  if (rooms.length > 0 && unread.length === rooms.length) return { ok: false, error: error ?? unavailable }
  return { ok: true, data: { calls: calls.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, LIMIT), unread } }
}
