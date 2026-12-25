import { describe, expect, it } from 'vitest'
import { Notifier } from '../../src/main/notify/notifier'
import type { EngineEvent } from '../../src/shared/engine-types'

const said = (seq: number, second: number, ...texts: string[]): EngineEvent => ({
  seq, type: texts.length > 1 ? 'reply.completed' : 'proactive.sent', at: new Date(2026, 11, 15, 12, 0, second).toISOString(),
  text: texts.join('\n'), ...(texts.length > 1 ? { messages: texts.map((text, index) => ({ message_id: `${index}`, index, text })) } : {}),
})

const ROOM = 'c:liria'
const ONE = { name: () => '서하', appName: () => '앱', muted: () => false }

function setup(change: { watching?: boolean; blocked?: boolean; enabled?: boolean; preview?: boolean } = {}) {
  const state = { watching: false, blocked: false, enabled: true, preview: false, ...change }
  const shown: string[] = []
  let last = ''
  const notifier = new Notifier({
    ...ONE, show: (title, body) => shown.push(`${title}: ${body}`),
    watching: () => state.watching, blocked: () => state.blocked, enabled: () => state.enabled, preview: () => state.preview,
    lastNotified: () => last, remember: (_room, at) => { last = at },
  })
  return { notifier, shown, state }
}

describe('알림', () => {
  it('내용은 기본으로 감추고 같은 말은 다시 알리지 않는다', () => {
    const { notifier, shown } = setup()
    notifier.accept(ROOM, [said(1, 1, '비밀 이야기')])
    notifier.accept(ROOM, [said(1, 1, '비밀 이야기')])
    expect(shown).toEqual(['서하: 새 메시지'])
  })

  it('미리보기를 켜면 내용을 보인다', () => {
    const { notifier, shown } = setup({ preview: true })
    notifier.accept(ROOM, [said(1, 1, '뭐 해?')])
    expect(shown).toEqual(['서하: 뭐 해?'])
  })

  it('여러 말은 개수로 한 번', () => {
    const { notifier, shown } = setup()
    notifier.accept(ROOM, [said(1, 1, '하나', '둘'), said(2, 2, '셋')])
    expect(shown).toEqual(['서하: 서하에게서 메시지 3개'])
  })

  it('보고 있거나 첫 실행 전이면 알리지 않는다', () => {
    for (const change of [{ watching: true }, { enabled: false }]) {
      const { notifier, shown, state } = setup(change)
      notifier.accept(ROOM, [said(1, 1, '안녕')])
      Object.assign(state, { watching: false, enabled: true })
      notifier.flush()
      expect(shown).toEqual([])
    }
  })

  it('방해 금지 동안 미뤘다가 풀리면 한 번, 그사이 봤으면 안 알린다', () => {
    const { notifier, shown, state } = setup({ blocked: true })
    notifier.accept(ROOM, [said(1, 1, '하나')])
    notifier.accept(ROOM, [said(2, 2, '둘')])
    expect(shown).toEqual([])
    state.blocked = false
    notifier.flush()
    notifier.flush()
    expect(shown).toEqual(['서하: 서하에게서 메시지 2개'])

    state.blocked = true
    notifier.accept(ROOM, [said(3, 3, '셋')])
    notifier.seen()
    state.blocked = false
    notifier.flush()
    expect(shown).toHaveLength(1)
  })
})

describe('따라잡기 알림', () => {
  it('나뉘어 온 지난 말을 모아 한 번만 알린다', () => {
    const shown: string[] = []
    const waiting: (() => void)[] = []
    let last = ''
    const notifier = new Notifier({
      ...ONE, show: (_title, body) => shown.push(body), watching: () => false, blocked: () => false, enabled: () => true,
      preview: () => false, lastNotified: () => last, remember: (_room, at) => { last = at },
      later: (run) => waiting.push(run),
    })
    notifier.accept(ROOM, [{ ...said(1, 1, '하나'), backfilled: true }])
    notifier.accept(ROOM, [{ ...said(2, 2, '둘'), backfilled: true }])
    expect(shown).toEqual([])
    expect(waiting).toHaveLength(1)
    waiting[0]!()
    expect(shown).toEqual(['서하에게서 메시지 2개'])
  })
})

describe('여러 방', () => {
  function two(change: { muted?: string; watching?: string } = {}) {
    const names: Record<string, string> = { 'c:jiwoo': '지우', 'c:liria': '리리아' }
    const shown: [string, string, string | null][] = []
    const last: Record<string, string> = {}
    const waiting: (() => void)[] = []
    const notifier = new Notifier({
      name: (roomId) => names[roomId]!, appName: () => '앱', show: (title, body, roomId) => shown.push([title, body, roomId]),
      watching: (roomId) => roomId === change.watching, muted: (roomId) => roomId === change.muted,
      blocked: () => false, enabled: () => true, preview: () => false,
      lastNotified: (roomId) => last[roomId] ?? '', remember: (roomId, at) => { last[roomId] = at },
      later: (run) => waiting.push(run),
    })
    return { notifier, shown, waiting, last }
  }

  it('그 친구의 이름으로 뜨고 그 방을 연다. 알린 곳은 방마다 따로다', () => {
    const { notifier, shown, last } = two()
    notifier.accept('c:jiwoo', [said(1, 5, '야')])
    notifier.accept('c:liria', [said(1, 1, '주인님')]) // 지우보다 이른 말도 리리아에게는 새 말
    expect(shown).toEqual([['지우', '새 메시지', 'c:jiwoo'], ['리리아', '새 메시지', 'c:liria']])
    expect(Object.keys(last)).toEqual(['c:jiwoo', 'c:liria'])
  })

  it('꺼진 동안 여러 명이 말하면 알림은 한 번', () => {
    const { notifier, shown, waiting } = two()
    notifier.accept('c:jiwoo', [{ ...said(1, 1, '하나', '둘'), backfilled: true }])
    notifier.accept('c:liria', [{ ...said(1, 2, '셋'), backfilled: true }])
    waiting[0]!()
    expect(shown).toEqual([['앱', '지우 외 1명에게서 메시지 3개', null]])
  })

  it('알림을 끈 방과 보고 있는 방은 알리지 않는다', () => {
    const { notifier, shown } = two({ muted: 'c:jiwoo', watching: 'c:liria' })
    notifier.accept('c:jiwoo', [said(1, 1, '야')])
    notifier.accept('c:liria', [said(1, 1, '네')])
    expect(shown).toEqual([])
  })
})
