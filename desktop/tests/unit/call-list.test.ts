import { describe, expect, it } from 'vitest'
import { collectCalls } from '../../src/main/call/list'
import type { Result } from '../../src/shared/ipc'

type Read = Result<Record<string, unknown>>
const call = (at: string) => ({ session_id: at, at, status: 'ended', video: false, direction: 'in', duration_s: 1, first_seq: 1 })
const got = (...ats: string[]): Read => ({ ok: true, data: { calls: ats.map(call) } })
const failed = (userMessage: string): Read => ({ ok: false, error: { code: 'engine_unavailable', retryable: true, userMessage } })
const rooms = [{ id: 'c:a', ok: true }, { id: 'c:b', ok: true }]
const from = (table: Record<string, Read>) => async (id: string) => table[id]!

describe('통화 목록 모으기', () => {
  it('최근 것부터 섞고 어느 방인지 적는다', async () => {
    const result = await collectCalls(rooms, from({ 'c:a': got('2026-12-25T10:00:00Z', '2026-12-23T10:00:00Z'), 'c:b': got('2026-12-24T10:00:00Z') }))
    expect(result.ok && result.data.calls.map((entry) => entry.roomId)).toEqual(['c:a', 'c:b', 'c:a'])
    expect(result.ok && result.data.unread).toEqual([])
  })
  it('일부만 실패하면 읽은 것과 못 읽은 방을 함께 준다', async () => {
    const result = await collectCalls(rooms, from({ 'c:a': got('2026-12-25T10:00:00Z'), 'c:b': failed('x') }))
    expect(result.ok && [result.data.calls.length, result.data.unread]).toEqual([1, ['c:b']])
  })
  it('모두 실패하면 빈 목록이 아니라 이유를 준다', async () => {
    const result = await collectCalls(rooms, from({ 'c:a': failed('첫 이유'), 'c:b': failed('둘째') }))
    expect(!result.ok && result.error.userMessage).toBe('첫 이유')
  })
  it('이어지지 않았거나 열 수 없는 방도 읽지 못한 것이다', async () => {
    const result = await collectCalls([{ id: 'c:a', ok: true }, { id: 'c:b', ok: false }], () => undefined)
    expect(result.ok).toBe(false)
  })
  it('친구가 없으면 빈 목록이 맞다', async () => {
    expect(await collectCalls([], () => undefined)).toEqual({ ok: true, data: { calls: [], unread: [] } })
  })
})
