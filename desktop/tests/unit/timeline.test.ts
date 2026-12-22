import { describe, expect, it } from 'vitest'
import { buildRows, day, mergeEvents, toMessages, turnStatus, typingDelay } from '../../src/renderer/app/chat/timeline'
import type { EngineEvent } from '../../src/shared/engine-types'

const at = (minute: number, second = 0) => new Date(2026, 11, 15, 13, minute, second).toISOString()
const input = (seq: number, id: string, minute: number): EngineEvent =>
  ({ seq, type: 'input.accepted', at: at(minute), message_id: id, text: `말 ${id}`, channel: 'messenger' })
const reply = (seq: number, minute: number, parts: string[]): EngineEvent => ({
  seq, type: 'reply.completed', at: at(minute), turn_id: 't1', attempt: 1, reply_to: ['a'], text: parts.join('\n'),
  channel: 'messenger', messages: parts.map((text, index) => ({ message_id: `t1:1:${index}`, index, text })),
})

describe('대화 줄', () => {
  it('읽기 전에는 1이 붙고 읽으면 사라진다', () => {
    const events = [input(1, 'a', 5)]
    expect(toMessages(events)[0]!.unread).toBe(true)
    expect(toMessages([...events, { seq: 2, type: 'message.read', at: at(20), message_ids: ['a'] }])[0]!.unread).toBe(false)
    expect(toMessages([{ ...events[0]!, channel: undefined }])[0]!.unread).toBe(false)
  })

  it('답의 메시지마다 줄을 만들고 1분 안의 말은 묶는다', () => {
    const rows = buildRows(toMessages([input(1, 'a', 5), reply(2, 7, ['손님 왔었어', '김밥 다 식었다'])]), [], false)
    expect(rows.map((row) => row.kind)).toEqual(['date', 'message', 'message', 'message'])
    const messages = rows.flatMap((row) => (row.kind === 'message' ? [[row.first, row.last]] : []))
    expect(messages).toEqual([[true, true], [true, false], [false, true]])
  })

  it('과거 시각의 말은 그 자리에 끼우고 날짜가 바뀌면 구분선', () => {
    const late: EngineEvent = { seq: 3, type: 'proactive.sent', at: new Date(2026, 11, 14, 22).toISOString(), text: '밤' }
    const rows = buildRows(toMessages([input(1, 'a', 5), late]), [], false)
    expect(rows.map((row) => row.kind)).toEqual(['date', 'message', 'date', 'message'])
    expect(day(late.at)).toBe('2026-12-14')
  })

  it('지움 표식은 받아 둔 원본을 비운다', () => {
    const merged = mergeEvents([reply(2, 7, ['비밀'])], [{ seq: 3, type: 'history.redacted', at: at(8), target_seq: 2 }])
    expect(JSON.stringify(merged)).not.toContain('비밀')
    expect(toMessages(merged)[0]!.redacted).toBe(true)
  })

  it('잘림 표식은 말한 데까지만 남긴다', () => {
    const merged = mergeEvents([reply(2, 7, ['하나둘셋', '넷'])],
      [{ seq: 3, type: 'reply.truncated', at: at(8), target_seq: 2, message_index: 0, chars: 2 }])
    expect(toMessages(merged).map((message) => message.text)).toEqual(['하나'])
  })

  it('보내는 중인 말과 쓰는 중을 끝에 붙인다', () => {
    const rows = buildRows([], [{ id: 'x', text: '안녕', at: at(9), failed: false }], true)
    expect(rows.map((row) => row.kind)).toEqual(['date', 'outgoing', 'typing'])
  })

  it('턴 상태', () => {
    const started: EngineEvent = { seq: 2, type: 'turn.started', at: at(6), turn_id: 't1', attempt: 1 }
    const failed: EngineEvent = { ...started, seq: 3, type: 'turn.failed', retryable: true, detail_code: 'network' }
    expect(turnStatus([started]).running).toBe(true)
    expect(turnStatus([started, failed])).toEqual({ running: false,
      failed: { turnId: 't1', attempt: 1, retryable: true, detail: 'network' } })
    expect(turnStatus([started, failed, input(4, 'b', 7)]).failed).toBeNull()
  })

  it('쓰는 시간은 0.8초에서 4초 사이', () => {
    expect([typingDelay('응'), typingDelay('가'.repeat(10)), typingDelay('가'.repeat(100))]).toEqual([800, 1200, 4000])
  })
})

describe('사진', () => {
  const sent: EngineEvent = { seq: 1, type: 'proactive.sent', at: at(5), text: '점심 이거',
    attachments: [{ type: 'photo', photo_id: 'lunch-01' }] }

  it('말 뒤에 사진 줄이 따라온다', () => {
    expect(toMessages([sent]).map((message) => [message.text, message.photoId])).toEqual(
      [['점심 이거', undefined], ['', 'lunch-01']])
  })

  it('지운 말의 사진은 남기지 않는다', () => {
    const merged = mergeEvents([sent], [{ seq: 2, type: 'history.redacted', at: at(6), target_seq: 1 }])
    expect(toMessages(merged).filter((message) => message.photoId)).toEqual([])
  })
})
